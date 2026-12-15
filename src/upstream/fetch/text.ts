import { config } from "../../config.js";
import { writeJsonLog } from "../../fileLogger.js";
import { getRequestContext } from "../../requestContext.js";
import { UpstreamChallengeError, UpstreamDisabledError } from "../errors.js";
import { getDataKind } from "../dataKind.js";
import { getUpstreamPriority } from "../priority.js";
import { acquireUpstreamSlot, getUpstreamLane, parseRateLimitHeader, reportUpstreamResult } from "../rateLimiter.js";
import { tryRelay } from "../relay.js";
import { trackUpstreamRequest } from "../tracker.js";
import { type UpstreamRequest, type UpstreamTextResponse } from "./types.js";
import { isCounted, fetchFollowingRedirects, readBodyLimited, toUpstreamError } from "./redirects.js";

/**
 * The only way to myTischtennis: queue, emergency brake, timeout, logging, statistics and report to the
 * circuit breaker. This function does not throw on error statuses (429, 5xx), the caller decides based on the
 * response.
 */
export async function fetchUpstreamText(request: UpstreamRequest): Promise<UpstreamTextResponse> {
    if (!config.upstream.enabled) {
        throw new UpstreamDisabledError();
    }

    const context = getRequestContext();
    const url = request.url.toString();

    const priority = getUpstreamPriority();

    const logBase = {
        requestId: context?.requestId,
        priority,
        dataKind: getDataKind(),
        clientIp: context?.ip,
        backendMethod: context?.method,
        backendUrl: context?.url,
        myttMethod: request.method,
        myttPath: request.path,
        myttUrl: url
    };

    // Device relay: the answer comes from the phone (or is still missing, then tryRelay throws). No server
    // traffic, hence neither slot nor budget nor breaker.
    const relayed = tryRelay(request);

    if (relayed) {
        void writeJsonLog("mytt_relay_served", { ...logBase, status: relayed.response.status });

        return relayed;
    }

    const counted = isCounted(request);
    const lane = getUpstreamLane(request.path);
    let release: () => void;

    try {
        release = await acquireUpstreamSlot({ lane, counted, priority });
    } catch (error) {
        void writeJsonLog("mytt_upstream_blocked", {
            ...logBase,
            reason: (error as { reason?: string }).reason ?? "unknown"
        });

        throw error;
    }

    const startedAt = Date.now();
    let response: Response | null = null;

    try {
        const outcome = await fetchFollowingRedirects(request);

        response = outcome.response;

        const durationMs = Date.now() - startedAt;
        const retryAfterHeader = response?.headers.get("retry-after") ?? null;
        const rateLimitHeader = response?.headers.get("ratelimit") ?? null;
        const quota = parseRateLimitHeader(rateLimitHeader);

        void writeJsonLog("mytt_upstream_request", {
            ...logBase,
            status: response?.status,
            ok: response?.ok ?? false,
            durationMs,
            localRateLimitCounted: counted,
            // Raw and parsed: shows how much quota myTischtennis still grants.
            rateLimit: rateLimitHeader,
            rateLimitRemaining: quota?.remaining,
            rateLimitResetAt: quota ? new Date(quota.resetAt).toISOString() : undefined,
            retryAfter: retryAfterHeader,
            redirectLocation: outcome.redirectLocation,
            redirects: outcome.redirects || undefined,
            challenge: outcome.challengeLocation ? true : undefined,
            simulated: response ? undefined : true,
            ...request.logExtra
        });

        trackUpstreamRequest({
            method: request.method,
            path: request.path,
            url,
            status: response?.status,
            ok: response?.ok ?? false,
            durationMs,
            kind: getDataKind(),
            priority
        });

        if (outcome.challengeLocation) {
            reportUpstreamResult({ lane, challenge: true });

            throw new UpstreamChallengeError(outcome.challengeLocation);
        }

        // Without a challenge fetchFollowingRedirects always returned a response.
        const finalResponse = response as Response;

        reportUpstreamResult({
            lane,
            status: finalResponse.status,
            retryAfterHeader,
            rateLimitHeader
        });

        const bodyText =
            request.maxBytes !== undefined
                ? await readBodyLimited(finalResponse, request.maxBytes)
                : await finalResponse.text();

        return { response: finalResponse, bodyText, finalUrl: outcome.finalUrl };
    } catch (error) {
        if (error instanceof UpstreamChallengeError) {
            throw error;
        }

        if (response) {
            // Headers arrived, the body did not in time: same handling as a timeout before the response.
            // Everything else (e.g. "too large") is already an UpstreamError and stays unchanged.
            if (error instanceof Error && (error.name === "TimeoutError" || error.name === "AbortError")) {
                reportUpstreamResult({ lane, networkError: true });

                throw toUpstreamError(error, request.timeoutMs);
            }

            throw error;
        }

        // No response (timeout, DNS, connection abort): counts for the breaker like a 5xx.
        reportUpstreamResult({ lane, networkError: true });

        trackUpstreamRequest({
            method: request.method,
            path: request.path,
            url,
            ok: false,
            durationMs: Date.now() - startedAt,
            errorName: error instanceof Error ? error.name : "UnknownError",
            errorMessage: error instanceof Error ? error.message : "Unknown error"
        });

        throw toUpstreamError(error, request.timeoutMs);
    } finally {
        release();
    }
}

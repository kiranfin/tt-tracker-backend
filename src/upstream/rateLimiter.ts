import { config } from "../config.js";
import { CircuitBreaker, type UpstreamResult } from "./circuitBreaker.js";
import { LocalRateLimitError } from "./errors.js";
import { RequestWindow } from "./requestWindow.js";
import { writeJsonLog } from "../fileLogger.js";
import { getDataKind } from "./dataKind.js";
import type { UpstreamPriority } from "./priority.js";
import { Throttle, type PaceChange, type Release } from "./throttle.js";

/**
 * myTischtennis has two parts that fail separately: the JSON API under /api/* (search, TTR, live matches,
 * depends on its database) and the web page including the `?_data` loaders (click-TT schedules, tables). If
 * the API hangs, the pages should stay reachable.
 */
export type UpstreamLane = "api" | "site";

export function getUpstreamLane(path: string): UpstreamLane {
    return path.startsWith("/api/") ? "api" : "site";
}

function createBreaker(lane: UpstreamLane) {
    return new CircuitBreaker({
        ...config.breaker,
        onOpen: (reason, pauseMs) => {
            console.warn(
                `myTischtennis circuit breaker (${lane}) opened (${reason}) for ${Math.round(pauseMs / 1000)}s`
            );
        }
    });
}

const breakers: Record<UpstreamLane, CircuitBreaker> = {
    api: createBreaker("api"),
    site: createBreaker("site")
};

// A challenge (/verify) applies to the IP, not to a lane: one shared breaker that requires a probe.
const challengeBreaker = new CircuitBreaker({
    ...config.challenge,
    serverErrorThreshold: 1,
    onOpen: (reason, pauseMs) => {
        console.warn(
            `myTischtennis verification challenge detected, all requests paused for ${Math.round(pauseMs / 60000)} min`
        );

        void writeJsonLog("mytt_challenge_detected", {
            reason,
            pauseMs,
            ...challengeBreaker.challengeStatus()
        });
    }
});

const requestWindow = new RequestWindow(config.budget.per30Min, {
    backgroundShare: config.budget.backgroundShare,
    kindLimits: config.budget.kindLimits
});

const throttle = new Throttle(config.throttle);

type QuotaState = {
    limit: number | null;
    remaining: number;
    resetAt: number;
};

let lastQuota: QuotaState | null = null;

/**
 * Reads the `ratelimit` header of myTischtennis, e.g. `"360-in-30min"; r=338; t=1504` (r = remaining
 * requests, t = seconds until the window resets).
 */
export function parseRateLimitHeader(
    header: string | null | undefined,
    now = Date.now()
): QuotaState | null {
    if (!header) {
        return null;
    }

    const remaining = /(?:^|;)\s*r=(\d+)/.exec(header);
    const reset = /(?:^|;)\s*t=(\d+)/.exec(header);

    if (!remaining || !reset) {
        return null;
    }

    const limit = /"(\d+)-in-/.exec(header);

    return {
        limit: limit ? Number(limit[1]) : null,
        remaining: Number(remaining[1]),
        resetAt: now + Number(reset[1]) * 1000
    };
}

function assertBreakerClosed(lane: UpstreamLane) {
    const breaker = breakers[lane];
    const remainingMs = breaker.remainingMs();

    if (remainingMs > 0) {
        throw new LocalRateLimitError(
            remainingMs,
            breaker.isRateLimited() ? "breaker_open" : "upstream_unavailable"
        );
    }
}

/**
 * Checks the challenge block. Returns true if this request is the only probe after the pause, otherwise
 * false. Throws while the pause runs or a probe is already underway.
 */
function admitThroughChallenge(): boolean {
    const admission = challengeBreaker.admit();

    if (!admission.allowed) {
        throw new LocalRateLimitError(admission.retryAfterMs, "upstream_challenge");
    }

    if (admission.probe) {
        void writeJsonLog("mytt_challenge_probe", challengeBreaker.challengeStatus());
    }

    return admission.probe;
}

function assertStillAdmitted(probe: boolean) {
    if (!challengeBreaker.stillAdmitted(probe)) {
        throw new LocalRateLimitError(
            Math.max(challengeBreaker.remainingMs(), 10_000),
            "upstream_challenge"
        );
    }
}

/**
 * Waits for a free upstream slot and returns the release function that must be called after the request. Rejected if the breaker of the lane is open, the emergency brake applies or the queue is full.
 *
 * counted=false (e.g. /api/ttr/*) bypasses queue and emergency brake, but not the breaker: if myTischtennis hangs, the cache comes right away instead of 15 seconds of waiting.
 */
export async function acquireUpstreamSlot(options: {
    lane: UpstreamLane;
    counted?: boolean;
    priority?: UpstreamPriority;
}): Promise<Release> {
    assertBreakerClosed(options.lane);

    const probe = admitThroughChallenge();

    try {
        if (options.counted === false) {
            return () => {};
        }

        const kind = getDataKind();

        requestWindow.assertAvailable(options.priority, kind);

        const release = await throttle.acquire(options.priority);

        // A breaker may have opened while waiting.
        try {
            assertBreakerClosed(options.lane);
            assertStillAdmitted(probe);
        } catch (error) {
            release();
            throw error;
        }

        requestWindow.record(options.priority, kind);

        return release;
    } catch (error) {
        // The probe was never sent: the next one may try.
        if (probe) {
            challengeBreaker.releaseProbe();
        }

        throw error;
    }
}

function logPaceChange(change: PaceChange | null, reason: "rate_limited" | "recovered") {
    if (!change) {
        return;
    }

    void writeJsonLog("mytt_pace_changed", {
        reason,
        fromIntervalMs: change.from,
        toIntervalMs: change.to
    });
}

/** Reports the result of an upstream call to the breaker (also for uncounted calls). */
export function reportUpstreamResult(
    result: UpstreamResult & {
        lane: UpstreamLane;
        rateLimitHeader?: string | null;
        // Weiterleitung auf /verify (Bot Schutz).
        challenge?: boolean;
    }
) {
    if (result.challenge) {
        challengeBreaker.reportChallenge();

        return;
    }

    // If myTischtennis answers normally again, the probe passed. A network error says nothing.
    if (challengeBreaker.challengeStatus().probeInFlight) {
        if (result.status !== undefined) {
            challengeBreaker.reportProbeSuccess();
        } else if (result.networkError) {
            challengeBreaker.releaseProbe();
        }
    }

    if (result.status === 429) {
        logPaceChange(throttle.slowDown(), "rate_limited");

        const quota = parseRateLimitHeader(result.rateLimitHeader);

        if (quota) {
            // Real quota (360 per 30 minutes) applies to the IP: both lanes until the reset (t=).
            const untilResetSeconds = Math.max(1, Math.ceil((quota.resetAt - Date.now()) / 1000));

            for (const breaker of Object.values(breakers)) {
                breaker.report({ ...result, retryAfterHeader: String(untilResetSeconds) });
            }

            lastQuota = quota;
        } else {
            // Without a ratelimit header it is no quota, the other lane keeps running.
            breakers[result.lane].report(result);
        }

        return;
    }

    breakers[result.lane].report(result);

    if (result.status !== undefined && result.status >= 200 && result.status < 300) {
        logPaceChange(throttle.recordSuccess(), "recovered");
    }

    const quota = parseRateLimitHeader(result.rateLimitHeader);

    if (!quota) {
        return;
    }

    lastQuota = quota;

    // Pause in time before the 429 until the end of the window.
    if (quota.remaining <= config.quotaReserve) {
        for (const breaker of Object.values(breakers)) {
            breaker.pauseFor("upstream_quota", quota.resetAt - Date.now());
        }
    }
}

/** Tests only: all breakers back to closed. */
export function resetBreakersForTests() {
    challengeBreaker.reset();

    for (const breaker of Object.values(breakers)) {
        breaker.reset();
    }
}

/**
 * May background work still start `requests` upstream requests now? No if a challenge is running, a breaker
 * is open or the budget for background no longer suffices.
 */
export function canRunBackgroundWork(requests = 1) {
    if (challengeBreaker.challengeStatus().active) {
        return false;
    }

    if (Object.values(breakers).some((breaker) => breaker.remainingMs() > 0)) {
        return false;
    }

    return requestWindow.remainingForBackground() >= requests;
}

export function getChallengeStatus() {
    return challengeBreaker.challengeStatus();
}

export function getRateLimitStatus() {
    return {
        ...requestWindow.status(),
        queue: throttle.status(),
        breaker: {
            api: breakers.api.status(),
            site: breakers.site.status()
        },
        upstreamQuota: lastQuota
            ? {
                  limit: lastQuota.limit,
                  remaining: lastQuota.remaining,
                  reserve: config.quotaReserve,
                  resetAt: new Date(lastQuota.resetAt).toISOString()
              }
            : null
    };
}

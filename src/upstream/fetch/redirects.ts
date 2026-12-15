import { config } from "../../config.js";
import { UpstreamError } from "../errors.js";
import { type UpstreamRequest } from "./types.js";

const MAX_REDIRECTS = 3;

type FetchOutcome = {
    response: Response | null;
    finalUrl: string;
    // First redirect target (Location or x-remix-redirect), even if it is not /verify.
    redirectLocation?: string;
    // Target if myTischtennis redirects to the verification page.
    challengeLocation?: string;
    redirects: number;
};

export function isCounted(request: UpstreamRequest) {
    return request.countTowardsLocalRateLimit ?? true;
}

function isVerifyLocation(location: string, base: URL) {
    try {
        const { pathname } = new URL(location, base);

        return pathname === "/verify" || pathname.startsWith("/verify/");
    } catch {
        return false;
    }
}

function isRedirectStatus(status: number) {
    return status === 301 || status === 302 || status === 303 || status === 307 || status === 308;
}

/**
 * Follows redirects itself (at most 3, same origin only) so a redirect to /verify is detected before the
 * verification page with its 429 looks like a rate limit. On a challenge it returns response=null (or the
 * redirect) and challengeLocation.
 */
export async function fetchFollowingRedirects(request: UpstreamRequest): Promise<FetchOutcome> {
    if (config.upstream.forceChallenge) {
        return {
            response: null,
            finalUrl: request.url.toString(),
            redirectLocation: "/verify?forced=1",
            challengeLocation: "/verify?forced=1",
            redirects: 1
        };
    }

    const signal = AbortSignal.timeout(request.timeoutMs);

    let url = request.url;
    let method = request.method;
    let body = request.body;
    let redirectLocation: string | undefined;
    let redirects = 0;

    while (true) {
        const response = await fetch(url, {
            method,
            headers: request.headers,
            body,
            signal,
            redirect: "manual"
        });

        // Remix answers a redirect on `?_data` requests with 204 and this header.
        const remixRedirect = response.headers.get("x-remix-redirect");
        const location = remixRedirect ?? (isRedirectStatus(response.status) ? response.headers.get("location") : null);

        if (location) {
            redirectLocation ??= location;

            if (isVerifyLocation(location, url)) {
                await response.body?.cancel().catch(() => undefined);

                return {
                    response,
                    finalUrl: url.toString(),
                    redirectLocation,
                    challengeLocation: location,
                    redirects
                };
            }
        }

        if (!isRedirectStatus(response.status) || !location) {
            return { response, finalUrl: url.toString(), redirectLocation, redirects };
        }

        await response.body?.cancel().catch(() => undefined);

        redirects += 1;

        if (redirects > MAX_REDIRECTS) {
            throw new UpstreamError(`Upstream redirected more than ${MAX_REDIRECTS} times`);
        }

        const next = new URL(location, url);

        if (next.origin !== url.origin) {
            throw new UpstreamError(`Upstream redirected to another origin (${next.origin})`);
        }

        // As in the browser: 303 and POST after 301/302 become GET without a body.
        if (response.status === 303 || ((response.status === 301 || response.status === 302) && method === "POST")) {
            method = "GET";
            body = undefined;
        }

        url = next;
    }
}

export async function readBodyLimited(response: Response, maxBytes: number): Promise<string> {
    if (!response.body) {
        return "";
    }

    const reader = response.body.getReader();
    const chunks: Buffer[] = [];
    let totalBytes = 0;

    while (true) {
        const { done, value } = await reader.read();

        if (done) {
            break;
        }

        totalBytes += value.byteLength;

        if (totalBytes > maxBytes) {
            await reader.cancel().catch(() => undefined);
            throw new UpstreamError(`Upstream response too large. Limit is ${maxBytes} bytes.`);
        }

        chunks.push(Buffer.from(value));
    }

    return Buffer.concat(chunks).toString("utf8");
}

export function toUpstreamError(error: unknown, timeoutMs: number) {
    if (error instanceof Error && (error.name === "TimeoutError" || error.name === "AbortError")) {
        return new UpstreamError(`Upstream timed out after ${timeoutMs}ms`);
    }

    return new UpstreamError(
        `Upstream request failed: ${error instanceof Error ? error.message : "unknown error"}`
    );
}

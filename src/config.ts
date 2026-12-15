import { resolve } from "node:path";

function readNumber(key: string, fallback: number, min = 0): number {
    const raw = process.env[key];

    if (!raw || raw.trim() === "") {
        return fallback;
    }

    const parsed = Number(raw);

    if (!Number.isFinite(parsed) || parsed < min) {
        console.warn(`Invalid ${key}="${raw}", falling back to ${fallback}`);
        return fallback;
    }

    return parsed;
}

function readBoolean(key: string, fallback: boolean): boolean {
    const raw = process.env[key]?.trim().toLowerCase();

    if (raw === "true" || raw === "1") {
        return true;
    }

    if (raw === "false" || raw === "0") {
        return false;
    }

    return fallback;
}

const SECOND_MS = 1000;
const MINUTE_MS = 60 * SECOND_MS;
const HOUR_MS = 60 * MINUTE_MS;
const DAY_MS = 24 * HOUR_MS;

const DEFAULT_USER_AGENT =
    process.env.MYTT_USER_AGENT?.trim() ||
    process.env.MYTT_HTML_USER_AGENT?.trim() ||
    "Mozilla/5.0 (compatible; TischtennisTracker/1.0)";

/**
 * All settings for myTischtennis and the cache, read once at startup.
 * `dotenv/config` must be loaded before (first import in server.ts).
 */
export const config = {
    upstream: {
        enabled: process.env.MYTT_UPSTREAM_ENABLED !== "false",
        baseUrl: process.env.MYTT_BASE_URL ?? "https://www.mytischtennis.de",
        // If the database behind myTischtennis hangs, the cache is served after this time instead of an
        // answer.
        requestTimeoutMs: readNumber("MYTT_REQUEST_TIMEOUT_MS", 8 * SECOND_MS, 1),
        htmlFallbackEnabled: readBoolean("MYTT_HTML_FALLBACK_ENABLED", true),
        // Development only: makes the JSON API fail on purpose to test the HTML fallback.
        forceApiFailure:
            process.env.NODE_ENV !== "production" &&
            readBoolean("MYTT_FORCE_API_FAILURE", false),
        // Development only: pretends myTischtennis redirects to /verify (without a real request).
        forceChallenge:
            process.env.NODE_ENV !== "production" &&
            readBoolean("MYTT_FORCE_CHALLENGE", false),
        // Honest user agent for all requests to myTischtennis (JSON and HTML), one source.
        userAgent: DEFAULT_USER_AGENT,
        html: {
            timeoutMs: readNumber("MYTT_HTML_TIMEOUT_MS", 5 * SECOND_MS, 1),
            maxBytes: readNumber("MYTT_HTML_MAX_BYTES", 1_500_000, 1),
            userAgent: DEFAULT_USER_AGENT
        }
    },

    throttle: {
        maxConcurrent: Math.floor(readNumber("MYTT_MAX_CONCURRENT", 2, 1)),
        // 150 ms (up to 6 to 7 requests per second) triggered 429 despite free quota. Steady and slow looks
        // less suspicious than short bursts.
        minIntervalMs: readNumber("MYTT_MIN_INTERVAL_MS", 1000),
        // If myTischtennis answers 429, the interval grows up to this value and shrinks again afterwards.
        maxIntervalMs: readNumber("MYTT_MAX_INTERVAL_MS", 3000),
        queueTimeoutMs: readNumber("MYTT_QUEUE_TIMEOUT_MS", 20 * SECOND_MS, 1),
        maxQueueLength: 200,
        // Background work (TTR estimate, canary) may wait longer, users go first.
        backgroundQueueTimeoutMs: readNumber("MYTT_BACKGROUND_QUEUE_TIMEOUT_MS", 60 * SECOND_MS, 1),
        maxBackgroundQueueLength: 200
    },

    // Own budget in the rolling 30 minute window (myTischtennis allows 360, we use at most a quarter).
    // Background work (refreshes, logos, canary) may only use a share of it, the rest stays for cache misses
    // a user is waiting for. 0 switches the budget off.
    budget: {
        per30Min: Math.floor(readNumber("MYTT_BUDGET_PER_30MIN", 90)),
        backgroundShare: Math.min(1, readNumber("MYTT_BACKGROUND_SHARE", 0.6)),
        // Capped per data kind so one kind can never drain the budget alone. Running match reports (many
        // viewers, several matches) may use at most 30 of 90, 60 stay for everything else. 0 lifts the cap.
        kindLimits: {
            MEETING: Math.floor(readNumber("MYTT_BUDGET_MEETING_PER_30MIN", 30))
        } as Record<string, number>
    },

    // myTischtennis reports its quota in the `ratelimit` header (currently 360 per 30 minutes). If only this
    // many remain, we pause until the reset instead of running into a 429.
    quotaReserve: Math.floor(readNumber("MYTT_QUOTA_RESERVE", 10)),

    breaker: {
        baseBackoffMs: MINUTE_MS,
        maxBackoffMs: 10 * MINUTE_MS,
        serverErrorThreshold: Math.floor(readNumber("MYTT_BREAKER_5XX_THRESHOLD", 3, 1))
    },

    // myTischtennis redirects to /verify (captcha): pause for both lanes, then a single probe. Every further
    // challenge doubles the pause up to the maximum.
    challenge: {
        baseBackoffMs: readNumber("MYTT_CHALLENGE_PAUSE_MS", 6 * HOUR_MS, 1),
        maxBackoffMs: readNumber("MYTT_CHALLENGE_MAX_PAUSE_MS", 24 * HOUR_MS, 1)
    },

    // Device relay: on a cache miss the phone fetches the raw data from myTischtennis and uploads it. The
    // backend alone still knows the URLs, parses, validates and caches.
    relay: {
        enabled: readBoolean("RELAY_ENABLED", true),
        // true: only logged-in app users may upload. false: anonymous devices are counted by their IP.
        requireAuth: readBoolean("RELAY_REQUIRE_AUTH", false),
        inboxTtlMs: readNumber("RELAY_INBOX_TTL_MS", 2 * MINUTE_MS, 1),
        maxBodyBytes: readNumber("RELAY_MAX_BODY_BYTES", 1_500_000, 1),
        maxResponsesPerUpload: 8,
        // Inbox and tickets together.
        maxEntries: 300,
        uploadsPer30Min: Math.floor(readNumber("RELAY_UPLOADS_PER_30MIN", 240, 1)),
        // How many club heads (logos) one call of /api/clubs/logos fetches through the phone. 0 switches it
        // off.
        logoHeadsPerCall: Math.floor(readNumber("RELAY_LOGO_HEADS_PER_CALL", 3)),
        // Lower limit for the maximum age the app may demand with x-tt-max-age. This way the same entry is
        // refetched at most this often across all users.
        minMaxAgeMs: readNumber("RELAY_MIN_MAX_AGE_MS", 5 * MINUTE_MS, 1)
    },

    features: {
        // The TTR estimate causes many myTT requests (match reports), switched off for now.
        ttrEstimate: readBoolean("TTR_ESTIMATE_ENABLED", false)
    },

    // Daily comparison of API against web page on fixed pages of an old season. 0 = off (local).
    canary: {
        intervalHours: readNumber("CANARY_INTERVAL_HOURS", 0),
        alertEmail: process.env.TTTRACKER_ALERT_EMAIL?.trim() || undefined
    },

    // Contact for the public pages (e.g. the note on deleting the account). Without a value a placeholder is
    // shown.
    contact: {
        email: process.env.TTTRACKER_CONTACT_EMAIL?.trim() || undefined
    },

    // Sharing by link: the pages under /s/... lead into the app (scheme, package) or to the store.
    share: {
        playStoreUrl:
            process.env.TTTRACKER_PLAY_STORE_URL?.trim() ||
            "https://play.google.com/store/apps/details?id=com.kiranfin.tttracker",
        appScheme: process.env.TTTRACKER_APP_SCHEME?.trim() || "tttracker",
        appPackage: process.env.TTTRACKER_APP_PACKAGE?.trim() || "com.kiranfin.tttracker"
    },

    // Permanent store (SQLite) for finished match reports and frozen opponent ratings.
    store: {
        enabled: readBoolean("STORE_ENABLED", true),
        file:
            process.env.STORE_FILE === ":memory:"
                ? ":memory:"
                : resolve(process.env.STORE_FILE ?? "data/store.db")
    },

    cache: {
        maxEntries: Math.floor(readNumber("CACHE_MAX_ENTRIES", 2000, 1)),
        staleMaxAgeMs: readNumber("CACHE_STALE_MAX_AGE_MS", 7 * DAY_MS),
        failedLoadRetryMs: readNumber("CACHE_FAILED_LOAD_RETRY_MS", 30 * SECOND_MS),
        persist: {
            enabled: readBoolean("CACHE_PERSIST_ENABLED", true),
            file: resolve(process.env.CACHE_PERSIST_FILE ?? "data/cache.json"),
            intervalMs: 5 * MINUTE_MS
        }
    }
} as const;

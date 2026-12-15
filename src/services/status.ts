import { getCacheEntries } from "../cache/index.js";
import { kindOfKey } from "../cacheKeys.js";
import { DATA_POLICIES } from "../policies.js";
import { getUpstreamUsage } from "../upstream/tracker.js";
import { getRateLimitStatus } from "../upstream/rateLimiter.js";

type KindStatus = {
    entries: number;
    fresh: number;
    // Expired but still usable: served immediately at the next access and renewed in the background.
    stale: number;
    newestAgeSeconds: number | null;
    oldestAgeSeconds: number | null;
    // When the next fresh entry expires, i.e. the earliest it is loaded again.
    nextRefreshAt: string | null;
    requestsLast30Min: { interactive: number; background: number };
    // Only for capped data kinds: how much of the share of the budget (limit) the server has used in the
    // window.
    serverLimit?: number;
    serverUsed?: number;
};

/**
 * Per data kind: how many entries are in the cache, how old they are, when the next one expires and how many
 * upstream requests they cost in the last 30 minutes (the budget window).
 */
export function getDataStatus(now = Date.now()) {
    const usage = getUpstreamUsage().byKindLast30Min;
    const kinds: Record<string, KindStatus> = {};

    for (const kind of Object.keys(DATA_POLICIES)) {
        kinds[kind] = {
            entries: 0,
            fresh: 0,
            stale: 0,
            newestAgeSeconds: null,
            oldestAgeSeconds: null,
            nextRefreshAt: null,
            requestsLast30Min: usage[kind] ?? { interactive: 0, background: 0 }
        };
    }

    const nextExpiry: Record<string, number> = {};

    for (const entry of getCacheEntries()) {
        const kind = kindOfKey(entry.key);
        const status = kind ? kinds[kind] : undefined;

        if (!kind || !status) {
            continue;
        }

        const ageSeconds = Math.max(0, Math.round((now - entry.fetchedAt) / 1000));

        status.entries += 1;
        status.newestAgeSeconds = Math.min(status.newestAgeSeconds ?? ageSeconds, ageSeconds);
        status.oldestAgeSeconds = Math.max(status.oldestAgeSeconds ?? ageSeconds, ageSeconds);

        if (now <= entry.expiresAt) {
            status.fresh += 1;
            nextExpiry[kind] = Math.min(nextExpiry[kind] ?? entry.expiresAt, entry.expiresAt);
        } else {
            status.stale += 1;
        }
    }

    for (const [kind, expiresAt] of Object.entries(nextExpiry)) {
        kinds[kind].nextRefreshAt = new Date(expiresAt).toISOString();
    }

    const rateLimit = getRateLimitStatus();

    for (const [kind, limit] of Object.entries(rateLimit.byKind)) {
        const status = kinds[kind];

        if (status) {
            status.serverLimit = limit.limit;
            status.serverUsed = limit.used;
        }
    }

    return {
        // Budget used in the rolling window, background and user separately.
        budget: {
            windowMinutes: rateLimit.windowMinutes,
            max: rateLimit.max,
            used: rateLimit.used,
            usedBackground: rateLimit.usedBackground,
            backgroundMax: rateLimit.backgroundMax,
            remaining: rateLimit.remaining,
            resetAt: rateLimit.resetAt,
            byKind: rateLimit.byKind
        },
        kinds,
        other: usage.other ?? { interactive: 0, background: 0 }
    };
}

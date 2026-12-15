import { config } from "../config.js";
import { writeJsonLog } from "../logger.js";
import { loadCacheFromDb, saveCacheToDb } from "./persistence.js";
import { ResilientCache, type ReadThroughParams } from "./resilientCache.js";
import type { LoadOrigin, ReadThroughResult } from "./types.js";

export { markLoadOrigin } from "./loadOrigin.js";
export type { CacheSource, ReadThroughResult } from "./types.js";

const { persist, ...cacheOptions } = config.cache;

const cache = new ResilientCache({
    ...cacheOptions,
    onRefreshFailed: ({ key, error }) => {
        void writeJsonLog("cache_refresh_failed", {
            key,
            errorName: error instanceof Error ? error.name : "UnknownError",
            errorMessage: error instanceof Error ? error.message : "Unknown error"
        });
    },
    onStaleServed: ({ key, ageMs, error }) => {
        void writeJsonLog("cache_stale_served", {
            key,
            ageSeconds: Math.round(ageMs / 1000),
            errorName: error instanceof Error ? error.name : "UnknownError",
            errorMessage: error instanceof Error ? error.message : "Unknown error"
        });
    }
});

export function readThrough<T>(params: ReadThroughParams<T>): Promise<ReadThroughResult<T>> {
    return cache.readThrough(params);
}

/** Fresh value or undefined, without loading. */
export function peekCached<T>(key: string): T | undefined {
    return cache.peek<T>(key);
}

/** Value while it is still usable (fresh or expired), without loading. */
export function peekUsableCached<T>(key: string): T | undefined {
    return cache.peekUsable<T>(key);
}

/** Stores a value directly (small lookups that fall out of a load as a by-product). */
export function putCached(
    key: string,
    value: unknown,
    ttlMs: number,
    staleMaxMs?: number,
    origin: LoadOrigin = "upstream"
) {
    cache.set(key, value, ttlMs, origin, staleMaxMs);
}

/** Age and expiry of all entries, without the values (for /debug/status). */
export function getCacheEntries() {
    return cache.snapshot().map(([key, entry]) => ({
        key,
        fetchedAt: entry.fetchedAt,
        expiresAt: entry.expiresAt,
        usableUntil: entry.usableUntil
    }));
}

export function getCachedValues(): unknown[] {
    return cache.usableValues();
}

export function getCacheStatus() {
    return {
        ...cache.status(),
        persist: {
            enabled: persist.enabled
        }
    };
}

/** Loads the persisted cache from Postgres and then persists it regularly. */
export async function initCachePersistence() {
    if (!persist.enabled) {
        return;
    }

    try {
        await loadCacheFromDb(cache);
    } catch (error) {
        console.warn("Could not load persisted cache", error);
    }

    setInterval(() => void flushCache(), persist.intervalMs).unref();
}

// Saving runs one after another: the run on shutdown waits for a timer run that is still going.
let saving: Promise<void> = Promise.resolve();

/** Persists the cache immediately, e.g. on shutdown. An error is logged and the cache keeps running. */
export function flushCache(): Promise<void> {
    if (!persist.enabled) {
        return Promise.resolve();
    }

    saving = saving.then(async () => {
        try {
            await saveCacheToDb(cache);
        } catch (error) {
            console.error("Could not persist cache", error);
        }
    });

    return saving;
}

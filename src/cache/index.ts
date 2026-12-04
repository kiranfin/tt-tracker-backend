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

/** Frischer Wert oder undefined, ohne zu laden. */
export function peekCached<T>(key: string): T | undefined {
    return cache.peek<T>(key);
}

/** Wert, solange er noch brauchbar ist (frisch oder abgelaufen), ohne zu laden. */
export function peekUsableCached<T>(key: string): T | undefined {
    return cache.peekUsable<T>(key);
}

/** Legt einen Wert direkt ab (Merkzettel, die als Nebenprodukt eines Loads entstehen). */
export function putCached(
    key: string,
    value: unknown,
    ttlMs: number,
    staleMaxMs?: number,
    origin: LoadOrigin = "upstream"
) {
    cache.set(key, value, ttlMs, origin, staleMaxMs);
}

/** Alter und Ablauf aller Einträge, ohne die Werte (für /debug/status). */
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

/** Lädt den gesicherten Cache aus Postgres und sichert ihn danach regelmäßig. */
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

// Sichern läuft nacheinander: Der Lauf beim Beenden wartet auf einen noch laufenden Lauf des Timers.
let saving: Promise<void> = Promise.resolve();

/** Sichert den Cache sofort, z.B. beim Beenden. Ein Fehler wird geloggt, der Cache läuft weiter. */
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

import { runWithLoadOrigin } from "./loadOrigin.js";
import type {
    CacheEntry,
    CacheTtl,
    LoadOrigin,
    ReadThroughResult
} from "./types.js";

export type ResilientCacheOptions = {
    maxEntries: number;
    staleMaxAgeMs: number;
    failedLoadRetryMs: number;
    now?: () => number;
    onStaleServed?: (info: { key: string; ageMs: number; error: unknown }) => void;
    // A background refresh (stale-while-revalidate) failed.
    onRefreshFailed?: (info: { key: string; error: unknown }) => void;
};

export type ReadThroughParams<T> = {
    key: string;
    ttlMs: CacheTtl<T>;
    load: () => Promise<T>;
    // How long the entry is good as a fallback after loading. Defaults to the global upper limit.
    staleMaxMs?: number;
    // true: an expired but still usable entry is returned immediately and refreshed in the background. Only
    // real cache misses wait for the load.
    swr?: boolean;
    // Load used for the background refresh, e.g. with background priority. Defaults to `load`.
    refreshLoad?: () => Promise<T>;
    // An entry older than this is not considered fresh (even if its TTL is still running). It is kept as a
    // fallback in case the load fails.
    maxAgeMs?: number;
    // An entry also counts as fresh as long as it is at most this old (even after its TTL expired). For loads
    // the server pays for itself: a live score may then stay longer. maxAgeMs wins.
    minFreshMs?: number;
    // The load runs over a different path than the one that failed (device relay instead of the server IP):
    // the pause after the failure (retryAt) does not apply then, otherwise a blocked server would also keep
    // the phones from loading.
    ignoreRetryAt?: boolean;
};

/** Errors that must not mark a source as broken (duck typed so the cache imports nothing from upstream). */
function hasSkipRetryDelay(error: unknown): boolean {
    return (error as { skipRetryDelay?: unknown } | null)?.skipRetryDelay === true;
}

type LoadedValue = {
    value: unknown;
    fetchedAt: number;
    origin: LoadOrigin;
};

/**
 * In-memory cache that can still serve data after the TTL has expired:
 * - fresh entries are returned immediately,
 * - concurrent loads for the same key share one promise,
 * - if the load fails and an expired entry exists, it is served as "stale".
 */
export class ResilientCache {
    private readonly entries = new Map<string, CacheEntry>();
    private readonly inFlight = new Map<string, Promise<LoadedValue>>();
    private readonly now: () => number;
    // Zählt jede Änderung der Einträge. Das Sichern merkt sich den Stand vor dem Schreiben und meldet danach nur
    // "gesichert", wenn sich währenddessen nichts geändert hat.
    private changes = 0;
    private savedChanges = 0;

    private readonly counters = {
        hits: 0,
        misses: 0,
        staleServed: 0,
        deduped: 0,
        loadFailures: 0,
        refreshes: 0,
        refreshFailures: 0
    };

    constructor(private readonly options: ResilientCacheOptions) {
        this.now = options.now ?? Date.now;
    }

    set(
        key: string,
        value: unknown,
        ttlMs: number,
        origin: LoadOrigin = "upstream",
        staleMaxMs?: number
    ) {
        const now = this.now();

        // Re-insert so the map order matches the age (oldest first).
        this.entries.delete(key);
        this.entries.set(key, {
            value,
            fetchedAt: now,
            expiresAt: now + ttlMs,
            usableUntil: now + Math.max(ttlMs, staleMaxMs ?? this.options.staleMaxAgeMs),
            origin
        });

        this.changes += 1;
        this.evict();
    }

    /** Fresh value without a load, e.g. for small lookups like the resolved Andro club number. */
    peek<T>(key: string): T | undefined {
        const entry = this.entries.get(key);

        return entry && this.now() <= entry.expiresAt ? (entry.value as T) : undefined;
    }

    /** Value while it is still usable (fresh or stale), without a load. */
    peekUsable<T>(key: string): T | undefined {
        const entry = this.entries.get(key);

        return entry && this.isUsableStale(entry) ? (entry.value as T) : undefined;
    }

    async readThrough<T>(params: ReadThroughParams<T>): Promise<ReadThroughResult<T>> {
        const { key } = params;
        const now = this.now();
        const entry = this.entries.get(key);

        const tooOld = params.maxAgeMs !== undefined && entry !== undefined && now - entry.fetchedAt > params.maxAgeMs;

        const withinMinFresh =
            params.minFreshMs !== undefined &&
            entry !== undefined &&
            now - entry.fetchedAt <= params.minFreshMs;

        if (entry && (now <= entry.expiresAt || withinMinFresh) && !tooOld) {
            this.counters.hits += 1;
            return this.toResult<T>(entry.value, "cache", entry.origin, entry.fetchedAt);
        }

        const stale = entry && this.isUsableStale(entry) ? entry : undefined;

        if (stale?.retryAt && now < stale.retryAt && !params.ignoreRetryAt) {
            this.counters.staleServed += 1;
            return this.toResult<T>(stale.value, "stale", stale.origin, stale.fetchedAt);
        }

        if (stale && params.swr) {
            this.refreshInBackground(params);

            return this.toResult<T>(stale.value, "cache", stale.origin, stale.fetchedAt);
        }

        this.counters.misses += 1;

        try {
            const loaded = await this.loadShared(params);
            return this.toResult<T>(loaded.value, loaded.origin, loaded.origin, loaded.fetchedAt);
        } catch (error) {
            const skipRetryDelay = hasSkipRetryDelay(error);

            if (!skipRetryDelay) {
                this.counters.loadFailures += 1;
            }

            const fallback = this.entries.get(key);

            if (!fallback || !this.isUsableStale(fallback)) {
                throw error;
            }

            // No source outage (e.g. the device relay is waiting for the phone): show the old value, but set
            // no pause so the next attempt may load again immediately.
            if (skipRetryDelay) {
                return this.toResult<T>(fallback.value, "stale", fallback.origin, fallback.fetchedAt);
            }

            fallback.retryAt = this.now() + this.options.failedLoadRetryMs;
            this.counters.staleServed += 1;

            this.options.onStaleServed?.({
                key,
                ageMs: this.now() - fallback.fetchedAt,
                error
            });

            return this.toResult<T>(fallback.value, "stale", fallback.origin, fallback.fetchedAt);
        }
    }

    status() {
        const now = this.now();
        let fresh = 0;

        for (const entry of this.entries.values()) {
            if (now <= entry.expiresAt) {
                fresh += 1;
            }
        }

        return {
            entries: this.entries.size,
            fresh,
            stale: this.entries.size - fresh,
            maxEntries: this.options.maxEntries,
            staleMaxAgeMs: this.options.staleMaxAgeMs,
            inFlight: this.inFlight.size,
            ...this.counters
        };
    }

    get hasUnsavedChanges() {
        return this.changes !== this.savedChanges;
    }

    /** Stand des Änderungszählers. Vor dem Sichern lesen und danach an `markSaved` geben. */
    get changeCount() {
        return this.changes;
    }

    /** All values that are still usable as a fallback (fresh or stale), e.g. for a local search. */
    usableValues(): unknown[] {
        return [...this.entries.values()]
            .filter((entry) => this.isUsableStale(entry))
            .map((entry) => entry.value);
    }

    snapshot(): Array<[string, CacheEntry]> {
        return [...this.entries.entries()];
    }

    /** Meldet den Stand `changeCount` als gesichert. Ist inzwischen etwas dazugekommen, bleibt der Cache "ungesichert". */
    markSaved(changeCount = this.changes) {
        this.savedChanges = Math.max(this.savedChanges, changeCount);
    }

    /** Takes over persisted entries as far as they are still usable as a fallback. Existing ones stay. */
    restore(entries: Array<[string, CacheEntry]>) {
        for (const [key, entry] of entries) {
            if (!this.entries.has(key) && this.isUsableStale(entry)) {
                this.entries.set(key, { ...entry, retryAt: undefined });
            }
        }

        this.evict();
    }

    /** Starts the refresh of an expired entry without anyone waiting for it. */
    private refreshInBackground<T>(params: ReadThroughParams<T>) {
        if (this.inFlight.has(params.key)) {
            this.counters.deduped += 1;
            return;
        }

        this.counters.refreshes += 1;

        this.loadShared({ ...params, load: params.refreshLoad ?? params.load }).catch((error) => {
            if (hasSkipRetryDelay(error)) {
                return;
            }

            this.counters.refreshFailures += 1;

            // Spare the broken source until the next attempt; the fallback entry stays.
            const entry = this.entries.get(params.key);

            if (entry) {
                entry.retryAt = this.now() + this.options.failedLoadRetryMs;
            }

            this.options.onRefreshFailed?.({ key: params.key, error });
        });
    }

    private loadShared<T>(params: ReadThroughParams<T>): Promise<LoadedValue> {
        const running = this.inFlight.get(params.key);

        if (running) {
            this.counters.deduped += 1;
            return running;
        }

        const promise = this.loadAndStore(params);
        const clear = () => {
            this.inFlight.delete(params.key);
        };

        this.inFlight.set(params.key, promise);
        promise.then(clear, clear);

        return promise;
    }

    private async loadAndStore<T>(params: ReadThroughParams<T>): Promise<LoadedValue> {
        const { value, origin } = await runWithLoadOrigin(params.load);
        const ttlMs =
            typeof params.ttlMs === "function" ? params.ttlMs(value) : params.ttlMs;

        this.set(params.key, value, ttlMs, origin, params.staleMaxMs);

        return { value, origin, fetchedAt: this.now() };
    }

    private isUsableStale(entry: CacheEntry) {
        return this.now() <= (entry.usableUntil ?? entry.fetchedAt + this.options.staleMaxAgeMs);
    }

    private evict() {
        if (this.entries.size <= this.options.maxEntries) {
            return;
        }

        for (const [key, entry] of this.entries) {
            if (!this.isUsableStale(entry)) {
                this.entries.delete(key);
            }
        }

        for (const key of this.entries.keys()) {
            if (this.entries.size <= this.options.maxEntries) {
                break;
            }

            this.entries.delete(key);
        }
    }

    private toResult<T>(
        value: unknown,
        source: ReadThroughResult<T>["source"],
        origin: LoadOrigin,
        fetchedAt: number
    ): ReadThroughResult<T> {
        return {
            value: value as T,
            source,
            origin,
            fetchedAt: new Date(fetchedAt).toISOString()
        };
    }
}

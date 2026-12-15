/**
 * Where a freshly loaded value came from. "html" means the JSON API failed and the web page stepped in.
 * "relay" means the phone fetched the raw data from myTischtennis and uploaded it.
 */
export type LoadOrigin = "upstream" | "html" | "relay";

/** Where a response came from. "stale" is an expired entry that absorbs an error. */
export type CacheSource = "cache" | LoadOrigin | "stale";

export type CacheEntry = {
    value: unknown;
    fetchedAt: number;
    expiresAt: number;
    // Until then the entry is good as a fallback and for stale-while-revalidate. If missing (older persisted
    // entries), fetchedAt plus the global upper limit applies.
    usableUntil?: number;
    origin: LoadOrigin;
    // After a failed load the broken source is not hit again until then.
    retryAt?: number;
};

export type ReadThroughResult<T> = {
    value: T;
    source: CacheSource;
    // Where the value was originally loaded from, also for cache hits and stale responses.
    origin: LoadOrigin;
    fetchedAt: string;
};

/** Fixed duration or depending on the loaded value (e.g. live matches shorter). */
export type CacheTtl<T> = number | ((value: T) => number);

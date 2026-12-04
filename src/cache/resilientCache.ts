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
    // Eine Aktualisierung im Hintergrund (stale-while-revalidate) ist fehlgeschlagen.
    onRefreshFailed?: (info: { key: string; error: unknown }) => void;
};

export type ReadThroughParams<T> = {
    key: string;
    ttlMs: CacheTtl<T>;
    load: () => Promise<T>;
    // Wie lange der Eintrag nach dem Laden als Notnagel taugt. Standard ist die globale Obergrenze.
    staleMaxMs?: number;
    // true: ein abgelaufener, noch brauchbarer Eintrag wird sofort geliefert und im Hintergrund
    // aktualisiert. Nur echte Cache Misses warten auf den Load.
    swr?: boolean;
    // Load für die Aktualisierung im Hintergrund, z.B. mit Hintergrund Priorität. Standard ist `load`.
    refreshLoad?: () => Promise<T>;
    // Ein Eintrag, der älter ist, gilt nicht als frisch (auch wenn seine TTL noch läuft). Er bleibt als
    // Notnagel erhalten, falls der Load nicht klappt.
    maxAgeMs?: number;
    // Ein Eintrag gilt zusätzlich als frisch, solange er höchstens so alt ist (auch nach Ablauf seiner TTL). Für
    // Loads, die der Server selbst bezahlt: dann darf ein Live Stand länger stehen bleiben. maxAgeMs gewinnt.
    minFreshMs?: number;
    // Der Load läuft über einen anderen Weg als der gescheiterte (Device Relay statt Server IP): die Pause nach dem
    // Fehlschlag (retryAt) gilt dann nicht, sonst hielte ein gesperrter Server auch die Handys vom Laden ab.
    ignoreRetryAt?: boolean;
};

/** Fehler, die keine Quelle als kaputt markieren sollen (duck typed, damit cache nichts aus upstream importiert). */
function hasSkipRetryDelay(error: unknown): boolean {
    return (error as { skipRetryDelay?: unknown } | null)?.skipRetryDelay === true;
}

type LoadedValue = {
    value: unknown;
    fetchedAt: number;
    origin: LoadOrigin;
};

/**
 * In-Memory Cache, der Daten auch nach Ablauf der TTL noch ausliefern kann:
 * - frische Einträge kommen sofort zurück,
 * - gleichzeitige Loads für denselben Key teilen sich ein Promise,
 * - schlägt der Load fehl und es gibt einen abgelaufenen Eintrag, wird der als "stale" geliefert.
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

        // Neu einfügen, damit die Map-Reihenfolge dem Alter entspricht (älteste zuerst).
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

    /** Frischer Wert ohne Load, z.B. für kleine Merkzettel wie die aufgelöste Andro Vereinsnummer. */
    peek<T>(key: string): T | undefined {
        const entry = this.entries.get(key);

        return entry && this.now() <= entry.expiresAt ? (entry.value as T) : undefined;
    }

    /** Wert, solange er noch brauchbar ist (frisch oder stale), ohne Load. */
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

            // Kein Ausfall der Quelle (z.B. Device Relay wartet auf das Handy): alten Stand zeigen,
            // aber keine Pause, damit der nächste Versuch sofort wieder laden darf.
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

    /** Alle Werte, die noch als Notnagel taugen (frisch oder stale), z.B. für eine lokale Suche. */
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

    /** Übernimmt gespeicherte Einträge, soweit sie noch als Notnagel taugen. Bestehende bleiben. */
    restore(entries: Array<[string, CacheEntry]>) {
        for (const [key, entry] of entries) {
            if (!this.entries.has(key) && this.isUsableStale(entry)) {
                this.entries.set(key, { ...entry, retryAt: undefined });
            }
        }

        this.evict();
    }

    /** Startet die Aktualisierung eines abgelaufenen Eintrags, ohne dass jemand darauf wartet. */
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

            // Die kaputte Quelle bis zum nächsten Versuch schonen, der Notnagel bleibt erhalten.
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

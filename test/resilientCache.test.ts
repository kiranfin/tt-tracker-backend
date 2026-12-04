import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { markLoadOrigin } from "../src/cache/loadOrigin.js";
import { ResilientCache } from "../src/cache/resilientCache.js";

function createCache(overrides?: { maxEntries?: number; staleMaxAgeMs?: number }) {
    const clock = { now: 1_000_000 };

    const cache = new ResilientCache({
        maxEntries: overrides?.maxEntries ?? 100,
        staleMaxAgeMs: overrides?.staleMaxAgeMs ?? 60_000,
        failedLoadRetryMs: 5_000,
        now: () => clock.now
    });

    return { cache, clock };
}

describe("ResilientCache", () => {
    it("lets a load over another path skip the pause after a failed load", async () => {
        const { cache, clock } = createCache();

        await cache.readThrough({ key: "k", ttlMs: 1000, load: async () => "old" });
        clock.now += 2000;

        // Der Server scheitert (z.B. gesperrt): alter Stand und eine Pause bis zum nächsten Versuch.
        const failed = await cache.readThrough({
            key: "k",
            ttlMs: 1000,
            load: async () => {
                throw new Error("blocked");
            }
        });

        assert.equal(failed.source, "stale");

        let loads = 0;
        const load = async () => {
            loads += 1;
            return "new";
        };

        // Während der Pause lädt ein normaler Aufruf nicht, ein Aufruf über das Handy schon.
        const paused = await cache.readThrough({ key: "k", ttlMs: 1000, load });
        const relayed = await cache.readThrough({ key: "k", ttlMs: 1000, load, ignoreRetryAt: true });

        assert.equal(paused.source, "stale");
        assert.equal(relayed.value, "new");
        assert.equal(loads, 1);
    });

    it("serves a fresh entry without loading again", async () => {
        const { cache } = createCache();
        let loads = 0;
        const load = async () => ++loads;

        const first = await cache.readThrough({ key: "k", ttlMs: 1000, load });
        const second = await cache.readThrough({ key: "k", ttlMs: 1000, load });

        assert.equal(first.source, "upstream");
        assert.equal(second.source, "cache");
        assert.equal(second.value, 1);
        assert.equal(loads, 1);
    });

    it("reloads an entry that is still fresh by TTL but older than maxAgeMs", async () => {
        const { cache, clock } = createCache();
        let loads = 0;
        const load = async () => ++loads;

        await cache.readThrough({ key: "k", ttlMs: 10_000, load });

        clock.now += 4000;

        // Ohne maxAgeMs bleibt es beim Treffer.
        const plain = await cache.readThrough({ key: "k", ttlMs: 10_000, load });

        assert.equal(plain.source, "cache");
        assert.equal(loads, 1);

        // Jünger als maxAgeMs: weiter ein Treffer.
        const young = await cache.readThrough({ key: "k", ttlMs: 10_000, load, maxAgeMs: 5000 });

        assert.equal(young.source, "cache");
        assert.equal(loads, 1);

        // Älter als maxAgeMs: neu laden.
        const old = await cache.readThrough({ key: "k", ttlMs: 10_000, load, maxAgeMs: 3000 });

        assert.equal(old.source, "upstream");
        assert.equal(old.value, 2);
        assert.equal(loads, 2);
    });

    it("serves the old entry as stale when the reload for maxAgeMs fails", async () => {
        const { cache, clock } = createCache();

        await cache.readThrough({ key: "k", ttlMs: 10_000, load: async () => "old" });

        clock.now += 4000;

        const result = await cache.readThrough({
            key: "k",
            ttlMs: 10_000,
            maxAgeMs: 1000,
            load: async () => {
                throw new Error("down");
            }
        });

        assert.equal(result.source, "stale");
        assert.equal(result.value, "old");
    });

    it("keeps the origin of an html load on cache hits and stale answers", async () => {
        const { cache, clock } = createCache();

        const loaded = await cache.readThrough({
            key: "k",
            ttlMs: 1000,
            load: async () => {
                markLoadOrigin("html");
                return "page";
            }
        });
        const hit = await cache.readThrough({ key: "k", ttlMs: 1000, load: async () => "never" });

        assert.equal(loaded.origin, "html");
        assert.equal(hit.source, "cache");
        assert.equal(hit.origin, "html");

        clock.now += 2000;

        const stale = await cache.readThrough({
            key: "k",
            ttlMs: 1000,
            load: async () => {
                throw new Error("down");
            }
        });

        assert.equal(stale.source, "stale");
        assert.equal(stale.origin, "html");
    });

    it("shares one load between concurrent callers", async () => {
        const { cache } = createCache();
        let loads = 0;

        const load = async () => {
            loads += 1;
            await new Promise((resolve) => setTimeout(resolve, 10));
            return "value";
        };

        const results = await Promise.all(
            Array.from({ length: 20 }, () => cache.readThrough({ key: "k", ttlMs: 1000, load }))
        );

        assert.equal(loads, 1);
        assert.ok(results.every((result) => result.value === "value"));
        assert.equal(cache.status().deduped, 19);
    });

    it("serves a stale entry when the load fails", async () => {
        const { cache, clock } = createCache();

        await cache.readThrough({ key: "k", ttlMs: 1000, load: async () => "old" });
        clock.now += 2000;

        const result = await cache.readThrough({
            key: "k",
            ttlMs: 1000,
            load: async () => {
                throw new Error("upstream down");
            }
        });

        assert.equal(result.source, "stale");
        assert.equal(result.value, "old");
    });

    it("does not retry a failing source during the retry cooldown", async () => {
        const { cache, clock } = createCache();
        let loads = 0;

        const failing = async (): Promise<string> => {
            loads += 1;
            throw new Error("down");
        };

        await cache.readThrough({ key: "k", ttlMs: 1000, load: async () => "old" });
        clock.now += 2000;

        await cache.readThrough({ key: "k", ttlMs: 1000, load: failing });
        await cache.readThrough({ key: "k", ttlMs: 1000, load: failing });
        assert.equal(loads, 1);

        clock.now += 5000;
        await cache.readThrough({ key: "k", ttlMs: 1000, load: failing });
        assert.equal(loads, 2);
    });

    it("throws when the load fails and nothing usable is cached", async () => {
        const { cache, clock } = createCache({ staleMaxAgeMs: 10_000 });

        await assert.rejects(
            cache.readThrough({
                key: "missing",
                ttlMs: 1000,
                load: async () => {
                    throw new Error("boom");
                }
            }),
            /boom/
        );

        await cache.readThrough({ key: "k", ttlMs: 1000, load: async () => "old" });
        clock.now += 20_000;

        await assert.rejects(
            cache.readThrough({
                key: "k",
                ttlMs: 1000,
                load: async () => {
                    throw new Error("boom");
                }
            }),
            /boom/
        );
    });

    it("reports html when the load used the fallback source", async () => {
        const { cache } = createCache();

        const result = await cache.readThrough({
            key: "k",
            ttlMs: 1000,
            load: async () => {
                markLoadOrigin("html");
                return "from page";
            }
        });

        assert.equal(result.source, "html");
    });

    it("derives the ttl from the loaded value", async () => {
        const { cache, clock } = createCache();

        await cache.readThrough({
            key: "k",
            ttlMs: (value: { live: boolean }) => (value.live ? 100 : 10_000),
            load: async () => ({ live: true })
        });

        clock.now += 500;

        const result = await cache.readThrough({
            key: "k",
            ttlMs: 100,
            load: async () => ({ live: false })
        });

        assert.equal(result.source, "upstream");
    });

    it("evicts the oldest entries beyond the size limit", async () => {
        const { cache } = createCache({ maxEntries: 2 });

        cache.set("a", 1, 1000);
        cache.set("b", 2, 1000);
        cache.set("c", 3, 1000);

        assert.equal(cache.status().entries, 2);
        assert.deepEqual(
            cache.snapshot().map(([key]) => key),
            ["b", "c"]
        );
    });

    it("restores persisted entries as stale data", async () => {
        const { cache: original } = createCache();
        original.set("k", "persisted", 1000);

        const { cache: restored, clock } = createCache();
        restored.restore(original.snapshot());
        clock.now += 5000;

        const result = await restored.readThrough({
            key: "k",
            ttlMs: 1000,
            load: async () => {
                throw new Error("offline");
            }
        });

        assert.equal(result.source, "stale");
        assert.equal(result.value, "persisted");
    });

    it("serves the old value without a retry pause when the error skips the retry delay", async () => {
        const { cache, clock } = createCache();
        const failures: unknown[] = [];

        cache.set("k", "old", 1000);
        clock.now += 5000;

        const waiting = Object.assign(new Error("waiting for device"), { skipRetryDelay: true });
        const first = await cache.readThrough({
            key: "k",
            ttlMs: 1000,
            load: async () => {
                throw waiting;
            }
        });

        assert.equal(first.source, "stale");
        assert.equal(first.value, "old");
        assert.equal(cache.status().loadFailures, 0);

        // Kein retryAt: der nächste Versuch lädt sofort wieder.
        const second = await cache.readThrough({ key: "k", ttlMs: 1000, load: async () => "new" });

        assert.equal(second.value, "new");
        assert.deepEqual(failures, []);
    });

    it("rethrows a skip-retry-delay error when there is no old value", async () => {
        const { cache } = createCache();
        const waiting = Object.assign(new Error("waiting for device"), { skipRetryDelay: true });

        await assert.rejects(
            cache.readThrough({
                key: "none",
                ttlMs: 1000,
                load: async () => {
                    throw waiting;
                }
            }),
            waiting
        );
    });

    it("does not pause or report a background refresh that skips the retry delay", async () => {
        const reported: unknown[] = [];
        const clock = { now: 1_000_000 };
        const cache = new ResilientCache({
            maxEntries: 100,
            staleMaxAgeMs: 60_000,
            failedLoadRetryMs: 5_000,
            now: () => clock.now,
            onRefreshFailed: (info) => reported.push(info)
        });

        cache.set("k", "old", 1000);
        clock.now += 5000;

        const waiting = Object.assign(new Error("waiting for device"), { skipRetryDelay: true });

        await cache.readThrough({
            key: "k",
            ttlMs: 1000,
            swr: true,
            load: async () => {
                throw waiting;
            }
        });
        await new Promise((resolve) => setImmediate(resolve));

        assert.deepEqual(reported, []);
        assert.equal(cache.status().refreshFailures, 0);
    });

    describe("minFreshMs", () => {
        it("keeps an expired entry fresh while it is younger than minFreshMs", async () => {
            const { cache, clock } = createCache();
            let loads = 0;
            const load = async () => ++loads;

            await cache.readThrough({ key: "k", ttlMs: 1000, load });

            clock.now += 5000;

            const held = await cache.readThrough({ key: "k", ttlMs: 1000, load, minFreshMs: 10_000 });

            assert.equal(held.source, "cache");
            assert.equal(held.value, 1);
            assert.equal(loads, 1);

            // Ohne minFreshMs bleibt es beim Ablauf der TTL.
            const plain = await cache.readThrough({ key: "k", ttlMs: 1000, load });

            assert.equal(plain.source, "upstream");
            assert.equal(loads, 2);
        });

        it("reloads once the entry is older than minFreshMs", async () => {
            const { cache, clock } = createCache();
            let loads = 0;
            const load = async () => ++loads;

            await cache.readThrough({ key: "k", ttlMs: 1000, load });

            clock.now += 10_001;

            const result = await cache.readThrough({ key: "k", ttlMs: 1000, load, minFreshMs: 10_000 });

            assert.equal(result.source, "upstream");
            assert.equal(loads, 2);
        });

        it("lets maxAgeMs win over minFreshMs", async () => {
            const { cache, clock } = createCache();
            let loads = 0;
            const load = async () => ++loads;

            await cache.readThrough({ key: "k", ttlMs: 1000, load });

            clock.now += 5000;

            const result = await cache.readThrough({
                key: "k",
                ttlMs: 1000,
                load,
                minFreshMs: 10_000,
                maxAgeMs: 2000
            });

            assert.equal(result.source, "upstream");
            assert.equal(loads, 2);
        });
    });
});

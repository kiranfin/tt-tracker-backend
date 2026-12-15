import assert from "node:assert/strict";
import { afterEach, describe, it } from "node:test";
import Fastify from "fastify";

import { loadCacheFromDb, saveCacheToDb } from "../src/cache/persistence.js";
import { ResilientCache } from "../src/cache/resilientCache.js";
import { getCanarySnapshot, KEEP_CANARY_SNAPSHOTS, saveCanarySnapshot } from "../src/canary/runCanary.js";
import { writeJsonLog } from "../src/logger.js";
import { adminRoutes } from "../src/routes/adminRoutes.js";
import { useTestDb } from "./db.js";

const getDb = useTestDb();

function createCache() {
    const clock = { now: Date.now() };

    const cache = new ResilientCache({
        maxEntries: 100,
        staleMaxAgeMs: 60_000,
        failedLoadRetryMs: 5_000,
        now: () => clock.now
    });

    return { cache, clock };
}

describe("cache persistence", () => {
    it("saves the entries and restores them in a fresh cache", async () => {
        const { cache } = createCache();

        cache.set("a", { x: 1 }, 1000);
        cache.set("b", "text", 1000);

        await saveCacheToDb(cache);

        assert.equal(cache.hasUnsavedChanges, false);

        const { cache: restored } = createCache();

        await loadCacheFromDb(restored);

        assert.deepEqual(
            restored.snapshot().map(([key]) => key).sort(),
            ["a", "b"]
        );
        assert.deepEqual(restored.peekUsable("a"), { x: 1 });
    });

    it("writes nothing when nothing changed", async () => {
        const { cache } = createCache();

        cache.set("a", 1, 1000);
        await saveCacheToDb(cache);

        // Ein Eintrag, der nur in der DB steht, bleibt unangetastet, solange der Cache nicht ungesichert ist.
        await getDb()
            .insertInto("cache_entries")
            .values({ key: "other", entry: JSON.stringify({ value: 1, fetchedAt: 1, expiresAt: 2, origin: "upstream" }) })
            .execute();
        await saveCacheToDb(cache);

        const rows = await getDb().selectFrom("cache_entries").select("key").execute();

        assert.equal(rows.length, 2);
    });

    it("replaces the old state with the current one", async () => {
        const { cache } = createCache();

        cache.set("old", 1, 1000);
        await saveCacheToDb(cache);

        const { cache: next } = createCache();

        next.set("new", 2, 1000);
        await saveCacheToDb(next);

        const rows = await getDb().selectFrom("cache_entries").select("key").execute();

        assert.deepEqual(rows.map((row) => row.key), ["new"]);
    });

    it("stays unsaved when the cache changes while it is being written", async () => {
        const { cache } = createCache();

        cache.set("a", 1, 1000);

        const saving = saveCacheToDb(cache);

        // Läuft zwischen dem Lesen der Einträge und dem Ende des Schreibens.
        cache.set("b", 2, 1000);
        await saving;

        assert.equal(cache.hasUnsavedChanges, true, "the change made during the save is not lost");

        await saveCacheToDb(cache);

        assert.equal(cache.hasUnsavedChanges, false);

        const rows = await getDb().selectFrom("cache_entries").select("key").execute();

        assert.deepEqual(rows.map((row) => row.key).sort(), ["a", "b"]);
    });

    it("keeps the old state when writing fails", async () => {
        const { cache } = createCache();

        cache.set("keep", 1, 1000);
        await saveCacheToDb(cache);

        const { cache: broken } = createCache();

        // Ein Wert, den JSON nicht darstellen kann (BigInt), lässt das Schreiben scheitern.
        broken.set("bad", 10n, 1000);

        await assert.rejects(saveCacheToDb(broken));
        assert.equal(broken.hasUnsavedChanges, true);

        const rows = await getDb().selectFrom("cache_entries").select("key").execute();

        assert.deepEqual(rows.map((row) => row.key), ["keep"]);
    });

    it("stores values with a NUL character", async () => {
        const { cache } = createCache();

        cache.set("nul", { text: "a" + String.fromCharCode(0) + "b" }, 1000);

        await assert.doesNotReject(saveCacheToDb(cache));
    });

    it("writes more entries than fit in one batch", async () => {
        const { cache } = createCache();
        const big = new ResilientCache({
            maxEntries: 5000,
            staleMaxAgeMs: 60_000,
            failedLoadRetryMs: 5_000,
            now: () => Date.now()
        });

        for (let index = 0; index < 1100; index += 1) {
            big.set(`k${index}`, index, 1000);
        }

        await saveCacheToDb(big);

        const row = await getDb()
            .selectFrom("cache_entries")
            .select((eb) => eb.fn.countAll<string>().as("n"))
            .executeTakeFirstOrThrow();

        assert.equal(Number(row.n), 1100);
        assert.ok(cache);
    });
});

describe("canary snapshots", () => {
    it("keeps only the latest snapshots", async () => {
        let lastId = "";

        for (let index = 0; index < KEEP_CANARY_SNAPSHOTS + 5; index += 1) {
            lastId = await saveCanarySnapshot("probe", `<html>${index}</html>`);
        }

        const rows = await getDb().selectFrom("canary_snapshots").select("id").execute();

        assert.equal(rows.length, KEEP_CANARY_SNAPSHOTS);
        assert.equal((await getCanarySnapshot(lastId))?.html, `<html>${KEEP_CANARY_SNAPSHOTS + 4}</html>`);
    });

    it("serves a stored page as plain text and answers 404 for unknown ids", async () => {
        const id = await saveCanarySnapshot("league_table", "<html><script>alert(1)</script></html>");
        const app = Fastify();

        await app.register(adminRoutes);

        try {
            const found = await app.inject({ method: "GET", url: `/api/admin/canary/snapshots/${id}` });

            assert.equal(found.statusCode, 200);
            assert.match(String(found.headers["content-type"]), /^text\/plain/);
            assert.equal(found.headers["x-content-type-options"], "nosniff");
            assert.equal(found.headers["x-canary-probe"], "league_table");
            assert.equal(found.body, "<html><script>alert(1)</script></html>");

            assert.equal((await app.inject({ method: "GET", url: "/api/admin/canary/snapshots/999999" })).statusCode, 404);
            assert.equal((await app.inject({ method: "GET", url: "/api/admin/canary/snapshots/abc" })).statusCode, 404);
        } finally {
            await app.close();
        }
    });

    it("stores a page with a NUL character", async () => {
        const id = await saveCanarySnapshot("probe", "a" + String.fromCharCode(0) + "b");

        assert.equal((await getCanarySnapshot(id))?.html, "ab");
    });
});

describe("logger", () => {
    const original = process.stdout.write;

    afterEach(() => {
        process.stdout.write = original;
    });

    it("writes one JSON line per event to stdout", async () => {
        const lines: string[] = [];

        process.stdout.write = ((chunk: string | Uint8Array) => {
            lines.push(String(chunk));
            return true;
        }) as typeof process.stdout.write;

        await writeJsonLog("test_event", { requestId: "r1", count: 2 });

        process.stdout.write = original;

        assert.equal(lines.length, 1);
        assert.ok(lines[0]!.endsWith("\n"));

        const entry = JSON.parse(lines[0]!) as Record<string, unknown>;

        assert.equal(entry.type, "test_event");
        assert.equal(entry.requestId, "r1");
        assert.equal(entry.count, 2);
        assert.ok(!Number.isNaN(Date.parse(String(entry.timestamp))));
    });
});

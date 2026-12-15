import assert from "node:assert/strict";
import { existsSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { DatabaseSync } from "node:sqlite";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { after, before, describe, it } from "node:test";

import { formatReport, importLegacy } from "../src/db/importLegacy.js";
import { useTestDb } from "./db.js";

const db = useTestDb();

const FUTURE = new Date(Date.now() + 3_600_000).toISOString();
const PAST = new Date(Date.now() - 3_600_000).toISOString();
const NOW_ISO = new Date().toISOString();

let dir: string;

function user(id: string, extra: Record<string, unknown> = {}) {
    return {
        id,
        username: id,
        passwordHash: "hash",
        salt: "salt",
        createdAt: NOW_ISO,
        updatedAt: NOW_ISO,
        ...extra
    };
}

before(() => {
    dir = mkdtempSync(join(tmpdir(), "legacy-"));

    writeFileSync(
        join(dir, "users.json"),
        JSON.stringify({
            users: {
                anna: user("anna", { email: "Anna@Example.de" }),
                ben: user("ben"),
                // Zweite Adresse derselben Person: die Unique Regel lehnt sie ab, ohne den Import zu stoppen.
                clara: user("clara", { email: "anna@example.de" }),
                kaputt: { id: "kaputt", username: "x" }
            }
        })
    );

    writeFileSync(
        join(dir, "password-resets.json"),
        JSON.stringify({
            tokens: {
                a: { id: "a", userId: "anna", tokenHash: "h-a", createdAt: NOW_ISO, expiresAt: FUTURE, usedAt: null },
                b: { id: "b", userId: "anna", tokenHash: "h-b", createdAt: NOW_ISO, expiresAt: PAST, usedAt: null },
                c: { id: "c", userId: "anna", tokenHash: "h-c", createdAt: NOW_ISO, expiresAt: FUTURE, usedAt: NOW_ISO }
            }
        })
    );

    // Cookies stehen unter `sessions` und dürfen nie gelesen werden, Freigaben der Altversion unter `grants`.
    writeFileSync(
        join(dir, "mytt-sessions.json"),
        JSON.stringify({
            sessions: { anna: { encryptedCookie: "v1:geheim" } },
            grants: {
                legacy: {
                    id: "legacy",
                    ownerUserId: "ben",
                    granteeUserId: "anna",
                    scopes: ["ttr:read"],
                    createdAt: NOW_ISO
                }
            }
        })
    );

    writeFileSync(
        join(dir, "cache.json"),
        JSON.stringify({
            version: 1,
            savedAt: NOW_ISO,
            entries: [
                ["k1", { value: { a: 1 }, fetchedAt: 1, expiresAt: 2, origin: "upstream" }],
                ["k2", { value: "kaputt" }]
            ]
        })
    );

    const sqlite = new DatabaseSync(join(dir, "store.db"));

    sqlite.exec(`
        PRAGMA journal_mode = WAL;
        CREATE TABLE mytt_grants (id TEXT PRIMARY KEY, owner_user_id TEXT, grantee_user_id TEXT, scopes TEXT,
            expires_at TEXT, created_at TEXT, revoked_at TEXT);
        CREATE TABLE mytt_snapshots (user_id TEXT PRIMARY KEY, nuid TEXT, ttr TEXT, ttr_fetched_at INTEGER,
            history TEXT, history_fetched_at INTEGER, last_upload_at INTEGER);
        CREATE TABLE meetings (meeting_id TEXT PRIMARY KEY, data TEXT, fetched_at INTEGER);
        CREATE TABLE opponent_ratings (meeting_id TEXT, person_id TEXT, ttr INTEGER, rated_at INTEGER,
            PRIMARY KEY (meeting_id, person_id));
    `);

    const grant = sqlite.prepare("INSERT INTO mytt_grants VALUES (?, ?, ?, ?, ?, ?, ?)");

    grant.run("g1", "anna", "ben", JSON.stringify(["ttr:read", "ttr_history:read"]), FUTURE, NOW_ISO, null);
    grant.run("g2", "anna", "fremd", JSON.stringify(["ttr:read"]), null, NOW_ISO, null);
    grant.run("g3", "anna", "anna", JSON.stringify(["ttr:read"]), null, NOW_ISO, null);
    grant.run("g4", "ben", "anna", JSON.stringify(["unbekannt"]), null, NOW_ISO, null);

    const snapshot = sqlite.prepare("INSERT INTO mytt_snapshots VALUES (?, ?, ?, ?, ?, ?, ?)");

    snapshot.run("anna", "N1", JSON.stringify({ ttr: 1500 }), 1_700_000_000_000, null, null, 1_700_000_100_000);
    snapshot.run("fremd", "N2", null, null, null, null, 1_700_000_100_000);

    sqlite.prepare("INSERT INTO meetings VALUES (?, ?, ?)").run("m1", JSON.stringify({ data: { id: "m1" } }), 1_700_000_000_000);

    const rating = sqlite.prepare("INSERT INTO opponent_ratings VALUES (?, ?, ?, ?)");

    rating.run("m1", "p1", 1400, 1_700_000_000_000);
    rating.run("m1", "p2", 1600, 1_700_000_000_000);

    sqlite.close();
});

after(() => {
    rmSync(dir, { recursive: true, force: true });
});

async function count(table: "users" | "password_resets" | "mytt_grants" | "mytt_snapshots" | "meetings" | "opponent_ratings" | "cache_entries") {
    const rows = await db().selectFrom(table).selectAll().execute();

    return rows.length;
}

describe("importLegacy", () => {
    it("dry run reports the numbers but writes nothing", async () => {
        const report = await importLegacy(db(), dir, { dryRun: true });

        assert.equal(report.dryRun, true);
        assert.equal(report.tables.users.inserted, 2);
        assert.equal(await count("users"), 0);
        assert.equal(await count("mytt_grants"), 0);
        assert.match(formatReport(report), /Trockenlauf/);
    });

    it("imports every source and skips what cannot be kept", async () => {
        const report = await importLegacy(db(), dir);

        // Konten: anna, ben. clara scheitert an der E-Mail Regel, kaputt ist unvollständig.
        assert.deepEqual(report.tables.users, { read: 4, inserted: 2, existing: 1, skipped: 1 });
        assert.equal(await count("users"), 2);

        // Nur der gültige, unbenutzte Token.
        assert.equal(report.tables.password_resets.inserted, 1);
        assert.equal(await count("password_resets"), 1);

        // g1 aus store.db und legacy aus der Datei. g2 (Konto fehlt), g3 (selbst), g4 (Scope) fallen weg.
        assert.equal(report.tables.mytt_grants.inserted, 2);
        assert.equal(report.tables.mytt_grants.skipped, 3);

        const grants = await db().selectFrom("mytt_grants").select(["id", "scopes"]).orderBy("id").execute();

        assert.deepEqual(
            grants.map((grant) => grant.id),
            ["g1", "legacy"]
        );
        assert.deepEqual(grants[0].scopes, ["ttr:read", "ttr_history:read"]);

        // Snapshot von "fremd" hat kein Konto.
        assert.equal(report.tables.mytt_snapshots.inserted, 1);
        assert.equal(report.tables.mytt_snapshots.skipped, 1);

        const snapshot = await db().selectFrom("mytt_snapshots").selectAll().where("user_id", "=", "anna").executeTakeFirstOrThrow();

        assert.deepEqual(snapshot.ttr, { ttr: 1500 });
        assert.equal(snapshot.last_upload_at.getTime(), 1_700_000_100_000);

        assert.equal(await count("meetings"), 1);
        assert.equal(await count("opponent_ratings"), 2);

        // Nur der gültige Cache Eintrag.
        assert.equal(report.tables.cache_entries.inserted, 1);
        assert.equal(report.tables.cache_entries.skipped, 1);
    });

    it("a second run changes nothing", async () => {
        await importLegacy(db(), dir);

        const second = await importLegacy(db(), dir);

        for (const table of ["users", "mytt_grants", "mytt_snapshots", "meetings", "opponent_ratings", "cache_entries"] as const) {
            assert.equal(second.tables[table].inserted, 0, table);
        }

        assert.equal(await count("users"), 2);
        assert.equal(await count("mytt_grants"), 2);
    });

    it("reads the WAL database from a copy and leaves the source folder untouched", async () => {
        const report = await importLegacy(db(), dir);

        assert.equal(report.tables.mytt_snapshots.read, 2);
        assert.equal(existsSync(join(dir, "store.db-shm")), false);
        assert.equal(existsSync(join(dir, "store.db-wal")), false);
    });

    it("works with an empty folder", async () => {
        const empty = mkdtempSync(join(tmpdir(), "legacy-empty-"));

        try {
            const report = await importLegacy(db(), empty);

            assert.equal(report.tables.users.read, 0);
            assert.ok(report.notes.some((note) => note.includes("users.json")));
        } finally {
            rmSync(empty, { recursive: true, force: true });
        }
    });
});

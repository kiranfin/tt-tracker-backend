import "dotenv/config";
import { copyFileSync, existsSync, mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { pathToFileURL } from "node:url";
import { DatabaseSync } from "node:sqlite";

import type { Db } from "./client.js";

/**
 * Einmaliger Import der Dateien der Altversion in Postgres (Phase E). Einziges Modul in `src/`, das noch Dateien und
 * `node:sqlite` anfassen darf (der Architektur Test lässt es zu).
 *
 *   node dist/db/importLegacy.js /legacy [--dry-run]
 *
 * Quellen im Ordner: users.json, password-resets.json (nur gültige Token), mytt-sessions.json (nur die Freigaben,
 * Cookies werden nie gelesen), store.db (Freigaben, Snapshots, Berichte, Ratings), cache.json.
 * Alles läuft in einer Transaktion mit ON CONFLICT DO NOTHING, ein zweiter Lauf ändert also nichts. Bei --dry-run
 * wird am Ende zurückgerollt, die Zahlen stimmen trotzdem.
 */

export type TableReport = {
    /** Zeilen in der Quelle. */
    read: number;
    /** Neu geschrieben. */
    inserted: number;
    /** Schon vorhanden (oder durch eine Unique Regel abgelehnt). */
    existing: number;
    /** Übersprungen, weil sie sich nicht übernehmen lassen (siehe `notes`). */
    skipped: number;
};

export type ImportReport = {
    dryRun: boolean;
    tables: Record<ImportTable, TableReport>;
    notes: string[];
};

const IMPORT_TABLES = [
    "users",
    "password_resets",
    "mytt_grants",
    "mytt_snapshots",
    "meetings",
    "opponent_ratings",
    "cache_entries"
] as const;

type ImportTable = (typeof IMPORT_TABLES)[number];

const VALID_SCOPES = new Set(["ttr:read", "ttr_history:read"]);
const USERNAME_PATTERN = /^[a-z0-9._-]{2,32}$/;
const MAX_NOTES = 50;

class DryRunRollback extends Error {
    constructor() {
        super("dry run");
    }
}

function emptyReport(dryRun: boolean): ImportReport {
    return {
        dryRun,
        tables: Object.fromEntries(
            IMPORT_TABLES.map((table) => [table, { read: 0, inserted: 0, existing: 0, skipped: 0 }])
        ) as Record<ImportTable, TableReport>,
        notes: []
    };
}

function isRecord(value: unknown): value is Record<string, unknown> {
    return typeof value === "object" && value !== null && !Array.isArray(value);
}

function asString(value: unknown): string | null {
    return typeof value === "string" && value !== "" ? value : null;
}

function toDate(value: unknown): Date | null {
    if (typeof value !== "string" && typeof value !== "number") {
        return null;
    }

    const date = new Date(value);

    return Number.isNaN(date.getTime()) ? null : date;
}

// jsonb nimmt kein NUL Zeichen an (siehe cache/persistence.ts).
function toJsonText(value: unknown) {
    return JSON.stringify(value).replaceAll("\\u0000", "");
}

function readJsonIfExists(file: string, notes: string[]): unknown {
    if (!existsSync(file)) {
        notes.push(`${file}: nicht gefunden, übersprungen`);
        return null;
    }

    return JSON.parse(readFileSync(file, "utf8"));
}

type Counter = { report: ImportReport; table: ImportTable };

function skip({ report, table }: Counter, reason: string) {
    report.tables[table].skipped += 1;

    if (report.notes.length < MAX_NOTES) {
        report.notes.push(`${table}: ${reason}`);
    } else if (report.notes.length === MAX_NOTES) {
        report.notes.push("... weitere Hinweise ausgelassen");
    }
}

/** Schreibt in Blöcken und zählt, wie viele Zeilen neu waren. `run` liefert die Zahl der eingefügten Zeilen. */
async function insertChunks<T>(
    { report, table }: Counter,
    rows: T[],
    size: number,
    run: (chunk: T[]) => Promise<bigint | undefined>
) {
    for (let index = 0; index < rows.length; index += size) {
        const chunk = rows.slice(index, index + size);
        const inserted = Number((await run(chunk)) ?? 0n);

        report.tables[table].inserted += inserted;
        report.tables[table].existing += chunk.length - inserted;
    }
}

type GrantInput = {
    id: string;
    ownerUserId: string;
    granteeUserId: string;
    scopes: string[];
    expiresAt: Date | null;
    createdAt: Date;
    revokedAt: Date | null;
};

function parseGrant(raw: unknown): GrantInput | string {
    if (!isRecord(raw)) {
        return "Eintrag ist kein Objekt";
    }

    const id = asString(raw.id);
    const ownerUserId = asString(raw.ownerUserId ?? raw.owner_user_id);
    const granteeUserId = asString(raw.granteeUserId ?? raw.grantee_user_id);
    const createdAt = toDate(raw.createdAt ?? raw.created_at);
    const rawScopes: unknown = raw.scopes;
    const scopes = Array.isArray(rawScopes)
        ? rawScopes.filter((scope): scope is string => typeof scope === "string" && VALID_SCOPES.has(scope))
        : [];

    if (!id || !ownerUserId || !granteeUserId || !createdAt) {
        return `Freigabe ${id ?? "?"} unvollständig`;
    }

    if (ownerUserId === granteeUserId) {
        return `Freigabe ${id} an sich selbst`;
    }

    if (scopes.length === 0) {
        return `Freigabe ${id} ohne gültigen Scope`;
    }

    const expiresRaw = raw.expiresAt ?? raw.expires_at;
    const revokedRaw = raw.revokedAt ?? raw.revoked_at;

    return {
        id,
        ownerUserId,
        granteeUserId,
        scopes: [...new Set(scopes)],
        expiresAt: expiresRaw ? toDate(expiresRaw) : null,
        createdAt,
        revokedAt: revokedRaw ? toDate(revokedRaw) : null
    };
}

type LegacySqliteCopy = { dir: string; file: string };

/**
 * Kopiert store.db (samt -wal, falls vorhanden) in ein temporäres Verzeichnis. Die alte Datenbank läuft im WAL Modus,
 * und SQLite braucht dafür beim Lesen eine schreibbare -shm Datei. Auf dem schreibgeschützten Mount (`./data:/legacy:ro`)
 * oder in einem Ordner, der nicht uid 1000 gehört, würde das Öffnen sonst scheitern. Das Original bleibt unberührt.
 */
function copyLegacySqlite(file: string, notes: string[]): LegacySqliteCopy | null {
    if (!existsSync(file)) {
        notes.push(`${file}: nicht gefunden, übersprungen`);
        return null;
    }

    const dir = mkdtempSync(join(tmpdir(), "legacy-store-"));
    const target = join(dir, "store.db");
    copyFileSync(file, target);

    if (existsSync(`${file}-wal`)) {
        copyFileSync(`${file}-wal`, `${target}-wal`);
    }

    return { dir, file: target };
}

function selectAll(sqlite: DatabaseSync, table: string, notes: string[]): Array<Record<string, unknown>> {
    try {
        return sqlite.prepare(`SELECT * FROM ${table}`).all();
    } catch (error) {
        notes.push(`store.db: Tabelle ${table} nicht lesbar (${error instanceof Error ? error.message : String(error)})`);
        return [];
    }
}

function parseJsonColumn(value: unknown): unknown {
    return typeof value === "string" ? JSON.parse(value) : null;
}

export async function importLegacy(db: Db, dir: string, options: { dryRun?: boolean } = {}): Promise<ImportReport> {
    const dryRun = options.dryRun === true;
    const report = emptyReport(dryRun);

    try {
        await db.transaction().execute(async (trx) => {
            // ---- Konten ----
            const users = readJsonIfExists(join(dir, "users.json"), report.notes);
            const userRows: Array<{
                id: string;
                username: string;
                email: string | null;
                email_normalized: string | null;
                password_hash: string;
                salt: string;
                created_at: Date;
                updated_at: Date;
            }> = [];
            const usersCounter: Counter = { report, table: "users" };

            if (isRecord(users) && isRecord(users.users)) {
                for (const raw of Object.values(users.users)) {
                    report.tables.users.read += 1;

                    if (!isRecord(raw)) {
                        skip(usersCounter, "Eintrag ist kein Objekt");
                        continue;
                    }

                    const id = asString(raw.id);
                    const username = asString(raw.username)?.trim().toLowerCase();
                    const passwordHash = asString(raw.passwordHash);
                    const salt = asString(raw.salt);
                    const createdAt = toDate(raw.createdAt);

                    if (!id || !username || !passwordHash || !salt || !createdAt) {
                        skip(usersCounter, `Konto ${id ?? "?"} unvollständig`);
                        continue;
                    }

                    if (!USERNAME_PATTERN.test(username)) {
                        skip(usersCounter, `Konto ${id}: Benutzername passt nicht zum Schema`);
                        continue;
                    }

                    const email = asString(raw.email);

                    userRows.push({
                        id,
                        username,
                        email,
                        email_normalized: asString(raw.emailNormalized) ?? email?.trim().toLowerCase() ?? null,
                        password_hash: passwordHash,
                        salt,
                        created_at: createdAt,
                        updated_at: toDate(raw.updatedAt) ?? createdAt
                    });
                }
            }

            await insertChunks(usersCounter, userRows, 500, async (chunk) => {
                const result = await trx
                    .insertInto("users")
                    .values(chunk)
                    .onConflict((conflict) => conflict.doNothing())
                    .executeTakeFirst();

                return result.numInsertedOrUpdatedRows;
            });

            // Alle Konten, auch die schon vorhandenen: Freigaben und Snapshots brauchen sie als Fremdschlüssel.
            const knownUsers = new Set((await trx.selectFrom("users").select("id").execute()).map((row) => row.id));

            // ---- Reset Token (nur gültige) ----
            const resets = readJsonIfExists(join(dir, "password-resets.json"), report.notes);
            const resetRows: Array<{
                id: string;
                user_id: string;
                token_hash: string;
                created_at: Date;
                expires_at: Date;
            }> = [];
            const resetCounter: Counter = { report, table: "password_resets" };

            if (isRecord(resets) && isRecord(resets.tokens)) {
                for (const raw of Object.values(resets.tokens)) {
                    report.tables.password_resets.read += 1;

                    if (!isRecord(raw)) {
                        skip(resetCounter, "Eintrag ist kein Objekt");
                        continue;
                    }

                    const id = asString(raw.id);
                    const userId = asString(raw.userId);
                    const tokenHash = asString(raw.tokenHash);
                    const createdAt = toDate(raw.createdAt);
                    const expiresAt = toDate(raw.expiresAt);

                    if (!id || !userId || !tokenHash || !createdAt || !expiresAt) {
                        skip(resetCounter, `Token ${id ?? "?"} unvollständig`);
                        continue;
                    }

                    // Benutzte und abgelaufene Token sind wertlos, der tägliche Job würde sie ohnehin löschen.
                    if (raw.usedAt || expiresAt.getTime() <= Date.now()) {
                        report.tables.password_resets.skipped += 1;
                        continue;
                    }

                    if (!knownUsers.has(userId)) {
                        skip(resetCounter, `Token ${id}: Konto ${userId} fehlt`);
                        continue;
                    }

                    resetRows.push({ id, user_id: userId, token_hash: tokenHash, created_at: createdAt, expires_at: expiresAt });
                }
            }

            await insertChunks(resetCounter, resetRows, 500, async (chunk) => {
                const result = await trx
                    .insertInto("password_resets")
                    .values(chunk)
                    .onConflict((conflict) => conflict.doNothing())
                    .executeTakeFirst();

                return result.numInsertedOrUpdatedRows;
            });

            // ---- SQLite ----
            const sqliteCopy = copyLegacySqlite(join(dir, "store.db"), report.notes);
            const sqlite = sqliteCopy ? new DatabaseSync(sqliteCopy.file) : null;

            try {
                // ---- Freigaben: erst die aus store.db, dann die ganz alten aus mytt-sessions.json ----
                const grantSources: unknown[] = sqlite ? selectAll(sqlite, "mytt_grants", report.notes) : [];
                const sessions = readJsonIfExists(join(dir, "mytt-sessions.json"), report.notes);

                // Nur `grants` wird gelesen. `sessions` (verschlüsselte Cookies) bleibt bewusst ungelesen.
                if (isRecord(sessions) && isRecord(sessions.grants)) {
                    grantSources.push(...Object.values(sessions.grants));
                }

                const grantCounter: Counter = { report, table: "mytt_grants" };
                const grantRows: Array<{
                    id: string;
                    owner_user_id: string;
                    grantee_user_id: string;
                    scopes: string[];
                    expires_at: Date | null;
                    created_at: Date;
                    revoked_at: Date | null;
                }> = [];
                const seenGrantIds = new Set<string>();

                for (const source of grantSources) {
                    report.tables.mytt_grants.read += 1;

                    const raw = isRecord(source) && typeof source.scopes === "string" ? { ...source, scopes: safeJson(source.scopes) } : source;
                    const grant = parseGrant(raw);

                    if (typeof grant === "string") {
                        skip(grantCounter, grant);
                        continue;
                    }

                    if (seenGrantIds.has(grant.id)) {
                        // Dieselbe Freigabe in store.db und in der Datei: einmal reicht.
                        report.tables.mytt_grants.existing += 1;
                        continue;
                    }

                    if (!knownUsers.has(grant.ownerUserId) || !knownUsers.has(grant.granteeUserId)) {
                        skip(grantCounter, `Freigabe ${grant.id}: Konto fehlt`);
                        continue;
                    }

                    seenGrantIds.add(grant.id);
                    grantRows.push({
                        id: grant.id,
                        owner_user_id: grant.ownerUserId,
                        grantee_user_id: grant.granteeUserId,
                        scopes: grant.scopes,
                        expires_at: grant.expiresAt,
                        created_at: grant.createdAt,
                        revoked_at: grant.revokedAt
                    });
                }

                await insertChunks(grantCounter, grantRows, 500, async (chunk) => {
                    const result = await trx
                        .insertInto("mytt_grants")
                        .values(chunk)
                        .onConflict((conflict) => conflict.doNothing())
                        .executeTakeFirst();

                    return result.numInsertedOrUpdatedRows;
                });

                if (sqlite) {
                    await importSnapshots(trx, sqlite, knownUsers, report);
                    await importMeetings(trx, sqlite, report);
                    await importRatings(trx, sqlite, report);
                }
            } finally {
                sqlite?.close();

                if (sqliteCopy) {
                    rmSync(sqliteCopy.dir, { recursive: true, force: true });
                }
            }

            // ---- Cache (optional) ----
            await importCache(trx, join(dir, "cache.json"), report);

            if (dryRun) {
                throw new DryRunRollback();
            }
        });
    } catch (error) {
        if (!(error instanceof DryRunRollback)) {
            throw error;
        }
    }

    return report;
}

function safeJson(text: string): unknown {
    try {
        return JSON.parse(text);
    } catch {
        return null;
    }
}

type Trx = Parameters<Parameters<ReturnType<Db["transaction"]>["execute"]>[0]>[0];

async function importSnapshots(trx: Trx, sqlite: DatabaseSync, knownUsers: Set<string>, report: ImportReport) {
    const counter: Counter = { report, table: "mytt_snapshots" };
    const rows: Array<{
        user_id: string;
        nuid: string;
        ttr: string | null;
        ttr_fetched_at: Date | null;
        history: string | null;
        history_fetched_at: Date | null;
        last_upload_at: Date;
    }> = [];

    for (const raw of selectAll(sqlite, "mytt_snapshots", report.notes)) {
        report.tables.mytt_snapshots.read += 1;

        const userId = asString(raw.user_id);
        const nuid = asString(raw.nuid);
        const lastUploadAt = toDate(raw.last_upload_at);

        if (!userId || !nuid || !lastUploadAt) {
            skip(counter, `Snapshot ${userId ?? "?"} unvollständig`);
            continue;
        }

        if (!knownUsers.has(userId)) {
            skip(counter, `Snapshot ${userId}: Konto fehlt`);
            continue;
        }

        try {
            const ttr = parseJsonColumn(raw.ttr);
            const history = parseJsonColumn(raw.history);

            rows.push({
                user_id: userId,
                nuid,
                ttr: ttr === null ? null : toJsonText(ttr),
                ttr_fetched_at: raw.ttr_fetched_at == null ? null : toDate(raw.ttr_fetched_at),
                history: history === null ? null : toJsonText(history),
                history_fetched_at: raw.history_fetched_at == null ? null : toDate(raw.history_fetched_at),
                last_upload_at: lastUploadAt
            });
        } catch {
            skip(counter, `Snapshot ${userId}: JSON nicht lesbar`);
        }
    }

    await insertChunks(counter, rows, 50, async (chunk) => {
        const result = await trx
            .insertInto("mytt_snapshots")
            .values(chunk)
            .onConflict((conflict) => conflict.doNothing())
            .executeTakeFirst();

        return result.numInsertedOrUpdatedRows;
    });
}

async function importMeetings(trx: Trx, sqlite: DatabaseSync, report: ImportReport) {
    const counter: Counter = { report, table: "meetings" };
    const rows: Array<{ meeting_id: string; data: string; fetched_at: Date }> = [];

    for (const raw of selectAll(sqlite, "meetings", report.notes)) {
        report.tables.meetings.read += 1;

        const meetingId = asString(raw.meeting_id);
        const fetchedAt = toDate(raw.fetched_at);

        if (!meetingId || !fetchedAt || typeof raw.data !== "string") {
            skip(counter, `Bericht ${meetingId ?? "?"} unvollständig`);
            continue;
        }

        const data = safeJson(raw.data);

        if (data === null) {
            skip(counter, `Bericht ${meetingId}: JSON nicht lesbar`);
            continue;
        }

        rows.push({ meeting_id: meetingId, data: toJsonText(data), fetched_at: fetchedAt });
    }

    await insertChunks(counter, rows, 50, async (chunk) => {
        const result = await trx
            .insertInto("meetings")
            .values(chunk)
            .onConflict((conflict) => conflict.doNothing())
            .executeTakeFirst();

        return result.numInsertedOrUpdatedRows;
    });
}

async function importRatings(trx: Trx, sqlite: DatabaseSync, report: ImportReport) {
    const counter: Counter = { report, table: "opponent_ratings" };
    const rows: Array<{ meeting_id: string; person_id: string; ttr: number; rated_at: Date }> = [];

    for (const raw of selectAll(sqlite, "opponent_ratings", report.notes)) {
        report.tables.opponent_ratings.read += 1;

        const meetingId = asString(raw.meeting_id);
        const personId = asString(raw.person_id);
        const ratedAt = toDate(raw.rated_at);
        const ttr = typeof raw.ttr === "number" ? raw.ttr : Number.NaN;

        if (!meetingId || !personId || !ratedAt || !Number.isInteger(ttr)) {
            skip(counter, `Rating ${meetingId ?? "?"}/${personId ?? "?"} unvollständig`);
            continue;
        }

        rows.push({ meeting_id: meetingId, person_id: personId, ttr, rated_at: ratedAt });
    }

    await insertChunks(counter, rows, 2000, async (chunk) => {
        const result = await trx
            .insertInto("opponent_ratings")
            .values(chunk)
            .onConflict((conflict) => conflict.doNothing())
            .executeTakeFirst();

        return result.numInsertedOrUpdatedRows;
    });
}

async function importCache(trx: Trx, file: string, report: ImportReport) {
    const counter: Counter = { report, table: "cache_entries" };
    const parsed = readJsonIfExists(file, report.notes);

    if (!isRecord(parsed) || parsed.version !== 1 || !Array.isArray(parsed.entries)) {
        return;
    }

    const rows: Array<{ key: string; entry: string }> = [];

    for (const item of parsed.entries) {
        report.tables.cache_entries.read += 1;

        const [key, entry]: unknown[] = Array.isArray(item) ? (item as unknown[]) : [];

        if (typeof key !== "string" || !isRecord(entry) || typeof entry.fetchedAt !== "number" || typeof entry.expiresAt !== "number") {
            skip(counter, "Cache Eintrag ungültig");
            continue;
        }

        rows.push({ key, entry: toJsonText(entry) });
    }

    await insertChunks(counter, rows, 200, async (chunk) => {
        const result = await trx
            .insertInto("cache_entries")
            .values(chunk)
            .onConflict((conflict) => conflict.doNothing())
            .executeTakeFirst();

        return result.numInsertedOrUpdatedRows;
    });
}

export function formatReport(report: ImportReport): string {
    const lines = [report.dryRun ? "Trockenlauf, es wurde nichts geschrieben." : "Import abgeschlossen.", ""];

    for (const table of IMPORT_TABLES) {
        const { read, inserted, existing, skipped } = report.tables[table];

        lines.push(
            `${table.padEnd(18)} gelesen ${read}, neu ${inserted}, schon vorhanden ${existing}, übersprungen ${skipped}`
        );
    }

    if (report.notes.length > 0) {
        lines.push("", "Hinweise:", ...report.notes.map((note) => `  ${note}`));
    }

    return lines.join("\n");
}

// ---- CLI ----
const isMain = process.argv[1] !== undefined && import.meta.url === pathToFileURL(process.argv[1]).href;

if (isMain) {
    const args = process.argv.slice(2);
    const dryRun = args.includes("--dry-run");
    const dir = args.find((arg) => !arg.startsWith("--"));

    if (!dir) {
        console.error("Aufruf: node dist/db/importLegacy.js <Ordner mit den alten Dateien> [--dry-run]");
        process.exit(1);
    }

    const { closeDb, getDb, waitForDb } = await import("./client.js");

    try {
        await waitForDb();
        console.info(formatReport(await importLegacy(getDb(), dir, { dryRun })));
        await closeDb();
    } catch (error) {
        console.error("Import fehlgeschlagen, es wurde nichts geschrieben.", error);
        await closeDb().catch(() => undefined);
        process.exit(1);
    }
}

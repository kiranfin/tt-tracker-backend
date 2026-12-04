import { Kysely, PostgresDialect, sql, WithSchemaPlugin } from "kysely";
import pg from "pg";

import { config } from "../config.js";
import { describeDbError } from "./errors.js";
import { DB_SCHEMA, type Database } from "./schema.js";

export type Db = Kysely<Database>;

let db: Db | null = null;
let injected = false;

/** Die Kysely Instanz mit Pool. Wird beim ersten Aufruf angelegt, die Verbindungen öffnen sich erst bei Bedarf. */
export function getDb(): Db {
    if (db) {
        return db;
    }

    if (!config.db.url) {
        throw new Error(
            "DATABASE_URL fehlt. Beispiel: postgres://ttr_app:<passwort>@db:5432/ttr (docker compose baut sie aus DB_APP_PASSWORD)."
        );
    }

    const pool = new pg.Pool({
        connectionString: config.db.url,
        max: config.db.poolMax,
        idleTimeoutMillis: 30_000,
        connectionTimeoutMillis: 5_000,
        statement_timeout: config.db.statementTimeoutMs,
        application_name: "tt-tracker-backend"
    });

    // Ohne Handler beendet ein Fehler auf einer ruhenden Verbindung (z.B. Neustart von Postgres) den Prozess.
    pool.on("error", (error) => {
        console.warn(`Postgres: Fehler auf einer ruhenden Verbindung, sie wird ersetzt (${describeDbError(error)})`);
    });

    db = new Kysely<Database>({
        dialect: new PostgresDialect({ pool }),
        plugins: [new WithSchemaPlugin(DB_SCHEMA)]
    });

    return db;
}

/**
 * Wartet beim Start, bis Postgres antwortet (der Compose Healthcheck deckt das meist ab, das hier fängt den Rest ab).
 * Wirft nach `maxMs`, dann startet das Backend nicht.
 */
export async function waitForDb(maxMs = 30_000): Promise<void> {
    const deadline = Date.now() + maxMs;
    let lastError: unknown = null;

    for (;;) {
        try {
            await sql`SELECT 1`.execute(getDb());
            return;
        } catch (error) {
            // Eine fehlende Konfiguration wird nicht besser, wenn man wartet.
            if (!config.db.url) {
                throw error;
            }

            lastError = error;

            if (Date.now() >= deadline) {
                throw new Error(`Postgres nach ${Math.round(maxMs / 1000)} s nicht bereit: ${describeDbError(lastError)}`);
            }

            await new Promise((resolve) => setTimeout(resolve, 1000));
        }
    }
}

export async function closeDb(): Promise<void> {
    const current = db;

    db = null;

    // Eine für Tests eingesetzte Instanz gehört dem Test.
    if (current && !injected) {
        await current.destroy();
    }

    injected = false;
}

/** Nur für Tests: setzt eine fertige Kysely Instanz (PGlite) ein, `null` setzt zurück. */
export function setDbForTests(testDb: Db | null) {
    db = testDb;
    injected = testDb !== null;
}

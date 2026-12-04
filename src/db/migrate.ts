import "dotenv/config";
import { Kysely, PostgresDialect } from "kysely";
import pg from "pg";

import { describeDbError } from "./errors.js";
import { migrateToLatest } from "./migrator.js";

// CLI für den Compose Dienst `migrate`: node dist/db/migrate.js
// Läuft mit der Owner Rolle (MIGRATION_DATABASE_URL), nie mit der App Rolle.

const url = process.env.MIGRATION_DATABASE_URL?.trim();

if (!url) {
    console.error("MIGRATION_DATABASE_URL fehlt. Die Migration läuft mit der Owner Rolle, nicht mit DATABASE_URL.");
    process.exit(1);
}

const pool = new pg.Pool({
    connectionString: url,
    max: 1,
    connectionTimeoutMillis: 10_000,
    application_name: "tt-tracker-migrate"
});

const db = new Kysely<unknown>({ dialect: new PostgresDialect({ pool }) });

async function waitForConnection(maxMs: number) {
    const deadline = Date.now() + maxMs;

    for (;;) {
        try {
            await pool.query("SELECT 1");
            return;
        } catch (error) {
            if (Date.now() >= deadline) {
                throw error;
            }

            await new Promise((resolve) => setTimeout(resolve, 1000));
        }
    }
}

try {
    await waitForConnection(30_000);

    const applied = await migrateToLatest(db);

    console.info(applied.length > 0 ? `Migrationen angewendet: ${applied.join(", ")}` : "Schema ist aktuell.");
    await db.destroy();
} catch (error) {
    console.error(`Migration fehlgeschlagen: ${describeDbError(error)}`);
    await db.destroy().catch(() => undefined);
    process.exit(1);
}

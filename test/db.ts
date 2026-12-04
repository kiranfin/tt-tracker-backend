import { after, before, beforeEach } from "node:test";
import { Kysely, sql, WithSchemaPlugin } from "kysely";
import { PGlite } from "@electric-sql/pglite";

import { setDbForTests, type Db } from "../src/db/client.js";
import { migrateToLatest } from "../src/db/migrator.js";
import { createPGliteDialect } from "./pgliteDialect.js";
import { DB_SCHEMA, TABLE_NAMES, type Database } from "../src/db/schema.js";

/**
 * Postgres im Arbeitsspeicher (PGlite), ohne Docker. Legt das Schema an, wendet die Migrationen an, setzt die
 * Instanz als `getDb()` ein und leert die Tabellen vor jedem Test. Am Anfang einer Testdatei aufrufen.
 */
export function useTestDb(): () => Db {
    let db: Db | null = null;

    before(async () => {
        db = new Kysely<Database>({
            dialect: createPGliteDialect(new PGlite()),
            plugins: [new WithSchemaPlugin(DB_SCHEMA)]
        });

        // Auf dem Server legt das Init Skript des Postgres Containers das Schema an.
        await sql.raw(`CREATE SCHEMA IF NOT EXISTS ${DB_SCHEMA}`).execute(db);
        await migrateToLatest(db);

        setDbForTests(db);
    });

    beforeEach(async () => {
        await sql
            .raw(`TRUNCATE ${TABLE_NAMES.map((table) => `${DB_SCHEMA}.${table}`).join(", ")} RESTART IDENTITY CASCADE`)
            .execute(db!);
    });

    after(async () => {
        setDbForTests(null);
        await db?.destroy();
        db = null;
    });

    return () => {
        if (!db) {
            throw new Error("useTestDb: die Datenbank ist noch nicht bereit (nur in Tests und Hooks benutzen).");
        }

        return db;
    };
}

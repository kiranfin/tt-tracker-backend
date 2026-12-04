import type { Kysely } from "kysely";
import { Migrator } from "kysely/migration";

import { migrationProvider } from "./migrations/index.js";
import { DB_SCHEMA } from "./schema.js";

/** Wendet alle offenen Migrationen an. Gibt die neu angewendeten Namen zurück, wirft bei einem Fehler. */
export async function migrateToLatest(db: Kysely<any>): Promise<string[]> {
    // Ohne Plugins: Die Migrationen schreiben das Schema selbst, ein WithSchemaPlugin würde dazwischenfunken.
    const migrator = new Migrator({
        db: db.withoutPlugins(),
        provider: migrationProvider,
        migrationTableSchema: DB_SCHEMA
    });

    const { error, results } = await migrator.migrateToLatest();

    for (const result of results ?? []) {
        if (result.status === "Error") {
            throw error ?? new Error(`Migration ${result.migrationName} failed`);
        }
    }

    if (error) {
        throw error;
    }

    return (results ?? []).filter((result) => result.status === "Success").map((result) => result.migrationName);
}

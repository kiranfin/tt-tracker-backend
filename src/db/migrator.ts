import type { Kysely } from "kysely";
import { Migrator } from "kysely/migration";

import { migrationProvider } from "./migrations/index.js";
import { DB_SCHEMA } from "./schema.js";

/** Wraps a non-Error rejection so `throw` always gets an Error object. */
function toError(error: unknown, fallback: string): Error {
    return error instanceof Error ? error : new Error(fallback, { cause: error });
}

/** Applies all pending migrations. Returns the names that were newly applied, throws on a failure. */
export async function migrateToLatest<DB>(db: Kysely<DB>): Promise<string[]> {
    // Without plugins: the migrations write the schema themselves, a WithSchemaPlugin would get in the way.
    const migrator = new Migrator({
        db: db.withoutPlugins(),
        provider: migrationProvider,
        migrationTableSchema: DB_SCHEMA
    });

    const { error, results } = await migrator.migrateToLatest();

    for (const result of results ?? []) {
        if (result.status === "Error") {
            throw toError(error, `Migration ${result.migrationName} failed`);
        }
    }

    if (error) {
        throw toError(error, "Migration failed");
    }

    return (results ?? []).filter((result) => result.status === "Success").map((result) => result.migrationName);
}

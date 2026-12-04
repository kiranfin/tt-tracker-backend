import type { Migration, MigrationProvider } from "kysely/migration";

import * as m0001 from "./0001_initial.js";

// Statisch registriert: der Migrator liest nichts aus dem Dateisystem, das Backend läuft mit read only Dateisystem.
// Neue Migrationen hier eintragen, der Name bestimmt die Reihenfolge.
const MIGRATIONS: Record<string, Migration> = {
    "0001_initial": m0001
};

export const migrationProvider: MigrationProvider = {
    async getMigrations() {
        return MIGRATIONS;
    }
};

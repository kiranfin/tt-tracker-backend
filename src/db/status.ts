import { sql } from "kysely";

import { getDb } from "./client.js";
import { describeDbError } from "./errors.js";

export type DbStatus = {
    ok: boolean;
    latencyMs: number | null;
    error: string | null;
    // Name der letzten angewendeten Migration.
    migration: string | null;
    counts: {
        users: number;
        passwordResets: number;
        grants: number;
        snapshots: number;
        meetings: number;
        opponentRatings: number;
        cacheEntries: number;
        canarySnapshots: number;
    } | null;
};

/** Für /debug/status. Wirft nie: ein Fehler steht im Ergebnis. */
export async function getDbStatus(): Promise<DbStatus> {
    const startedAt = Date.now();

    try {
        const db = getDb();

        const { rows } = await sql<{
            users: string;
            password_resets: string;
            grants: string;
            snapshots: string;
            meetings: string;
            opponent_ratings: string;
            cache_entries: string;
            canary_snapshots: string;
            migration: string | null;
        }>`
            SELECT
                (SELECT count(*) FROM ttr.users) AS users,
                (SELECT count(*) FROM ttr.password_resets) AS password_resets,
                (SELECT count(*) FROM ttr.mytt_grants) AS grants,
                (SELECT count(*) FROM ttr.mytt_snapshots) AS snapshots,
                (SELECT count(*) FROM ttr.meetings) AS meetings,
                (SELECT count(*) FROM ttr.opponent_ratings) AS opponent_ratings,
                (SELECT count(*) FROM ttr.cache_entries) AS cache_entries,
                (SELECT count(*) FROM ttr.canary_snapshots) AS canary_snapshots,
                (SELECT max(name) FROM ttr.kysely_migration) AS migration
        `.execute(db);

        const row = rows[0]!;

        return {
            ok: true,
            latencyMs: Date.now() - startedAt,
            error: null,
            migration: row.migration,
            counts: {
                users: Number(row.users),
                passwordResets: Number(row.password_resets),
                grants: Number(row.grants),
                snapshots: Number(row.snapshots),
                meetings: Number(row.meetings),
                opponentRatings: Number(row.opponent_ratings),
                cacheEntries: Number(row.cache_entries),
                canarySnapshots: Number(row.canary_snapshots)
            }
        };
    } catch (error) {
        return {
            ok: false,
            latencyMs: null,
            error: describeDbError(error),
            migration: null,
            counts: null
        };
    }
}

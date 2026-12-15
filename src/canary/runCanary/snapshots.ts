import { getDb } from "../../db/client.js";

/** How many pages stay in the database; older ones are deleted when a new one is saved. */
export const KEEP_CANARY_SNAPSHOTS = 30;

/** Saves the page and returns its ID. Keeps only the latest KEEP_CANARY_SNAPSHOTS. */
export async function saveCanarySnapshot(probeName: string, html: string): Promise<string> {
    return getDb()
        .transaction()
        .execute(async (trx) => {
            const row = await trx
                .insertInto("canary_snapshots")
                // Postgres cannot store NUL characters in text columns.
                .values({ probe: probeName, html: html.replaceAll("\u0000", "") })
                .returning("id")
                .executeTakeFirstOrThrow();

            await trx
                .deleteFrom("canary_snapshots")
                .where("id", "not in", (eb) =>
                    eb.selectFrom("canary_snapshots").select("id").orderBy("id", "desc").limit(KEEP_CANARY_SNAPSHOTS)
                )
                .execute();

            return String(row.id);
        });
}

/** The stored page for an ID, or null when it does not exist (any more). */
export async function getCanarySnapshot(id: string) {
    if (!/^\d{1,18}$/.test(id)) {
        return null;
    }

    const row = await getDb()
        .selectFrom("canary_snapshots")
        .select(["id", "probe", "created_at", "html"])
        .where("id", "=", id)
        .executeTakeFirst();

    return row ? { id: String(row.id), probe: row.probe, createdAt: row.created_at.toISOString(), html: row.html } : null;
}

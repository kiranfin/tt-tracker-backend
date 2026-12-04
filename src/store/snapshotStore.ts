import { sql } from "kysely";

import { getDb, type Db } from "../db/client.js";
import { guardDb } from "../db/errors.js";

export type SnapshotRow = {
    userId: string;
    nuid: string;
    // Rohe myTischtennis Antworten, bereits gegen die Schemas geprüft.
    ttr: unknown | null;
    ttrFetchedAt: number | null;
    history: unknown | null;
    historyFetchedAt: number | null;
    lastUploadAt: number;
};

type Row = {
    user_id: string;
    nuid: string;
    ttr: unknown | null;
    ttr_fetched_at: Date | null;
    history: unknown | null;
    history_fetched_at: Date | null;
    last_upload_at: Date;
};

function toRow(row: Row): SnapshotRow {
    return {
        userId: row.user_id,
        nuid: row.nuid,
        ttr: row.ttr ?? null,
        ttrFetchedAt: row.ttr_fetched_at ? row.ttr_fetched_at.getTime() : null,
        history: row.history ?? null,
        historyFetchedAt: row.history_fetched_at ? row.history_fetched_at.getTime() : null,
        lastUploadAt: row.last_upload_at.getTime()
    };
}

export function getSnapshotByUser(userId: string, db: Db = getDb()): Promise<SnapshotRow | null> {
    return guardDb(async () => {
        const row = await db.selectFrom("mytt_snapshots").selectAll().where("user_id", "=", userId).executeTakeFirst();

        return row ? toRow(row as Row) : null;
    });
}

/** Snapshots, die zu dieser Spieler ID hochgeladen wurden (normalerweise einer), neueste zuerst. */
export function listSnapshotsByNuid(nuid: string, db: Db = getDb()): Promise<SnapshotRow[]> {
    return guardDb(async () => {
        const rows = await db
            .selectFrom("mytt_snapshots")
            .selectAll()
            .where("nuid", "=", nuid)
            .orderBy("last_upload_at", "desc")
            .execute();

        return rows.map((row) => toRow(row as Row));
    });
}

/**
 * Sperrt die Zeile des Users bis zum Ende der Transaktion. Zwei gleichzeitige Uploads desselben Users laufen
 * danach hintereinander, auch beim allerersten Upload, wenn es noch keine Snapshot Zeile zum Sperren gibt.
 * NO KEY UPDATE, damit Freigaben für diesen User (Fremdschlüssel) nicht warten müssen.
 */
export async function lockUserRow(userId: string, db: Db) {
    await guardDb(() => db.selectFrom("users").select("id").where("id", "=", userId).forNoKeyUpdate().execute());
}

/**
 * Speichert den Snapshot eines Users in einer einzigen Anweisung. Nur die mitgeschickten Teile ändern sich,
 * ein anderer Teil bleibt, solange die Spieler ID gleich ist. Bei einer neuen Spieler ID beginnt der Snapshot
 * von vorn.
 */
export function saveSnapshot(
    params: {
        userId: string;
        nuid: string;
        ttr?: { value: unknown; fetchedAt: number };
        history?: { value: unknown; fetchedAt: number };
        now: number;
    },
    db: Db = getDb()
) {
    return guardDb(async () => {
        await db
            .insertInto("mytt_snapshots")
            .values({
                user_id: params.userId,
                nuid: params.nuid,
                ttr: params.ttr ? JSON.stringify(params.ttr.value) : null,
                ttr_fetched_at: params.ttr ? new Date(params.ttr.fetchedAt) : null,
                history: params.history ? JSON.stringify(params.history.value) : null,
                history_fetched_at: params.history ? new Date(params.history.fetchedAt) : null,
                last_upload_at: new Date(params.now)
            })
            .onConflict((conflict) =>
                conflict.column("user_id").doUpdateSet({
                    nuid: sql`excluded.nuid`,
                    // Neu mitgeschickt: ersetzen. Sonst behalten, aber nur bei gleicher Spieler ID.
                    ttr: sql`CASE WHEN excluded.ttr IS NOT NULL THEN excluded.ttr
                                  WHEN ttr.mytt_snapshots.nuid = excluded.nuid THEN ttr.mytt_snapshots.ttr END`,
                    ttr_fetched_at: sql`CASE WHEN excluded.ttr IS NOT NULL THEN excluded.ttr_fetched_at
                                             WHEN ttr.mytt_snapshots.nuid = excluded.nuid THEN ttr.mytt_snapshots.ttr_fetched_at END`,
                    history: sql`CASE WHEN excluded.history IS NOT NULL THEN excluded.history
                                      WHEN ttr.mytt_snapshots.nuid = excluded.nuid THEN ttr.mytt_snapshots.history END`,
                    history_fetched_at: sql`CASE WHEN excluded.history IS NOT NULL THEN excluded.history_fetched_at
                                                 WHEN ttr.mytt_snapshots.nuid = excluded.nuid THEN ttr.mytt_snapshots.history_fetched_at END`,
                    last_upload_at: sql`excluded.last_upload_at`
                })
            )
            .execute();
    });
}

export function deleteSnapshot(userId: string, db: Db = getDb()) {
    return guardDb(async () => {
        await db.deleteFrom("mytt_snapshots").where("user_id", "=", userId).execute();
    });
}

/**
 * Löscht Snapshots von Besitzern, die gerade nichts mehr teilen (alle Freigaben widerrufen oder abgelaufen).
 * Widerruf und Konto Löschen erledigen das sofort, dies fängt den Ablauf einer Freigabe auf.
 */
export function purgeUnsharedSnapshots(now = Date.now(), db: Db = getDb()): Promise<number> {
    return guardDb(async () => {
        const result = await db
            .deleteFrom("mytt_snapshots")
            .where("user_id", "not in", (eb) =>
                eb
                    .selectFrom("mytt_grants")
                    .select("owner_user_id")
                    .where("revoked_at", "is", null)
                    .where((inner) => inner.or([inner("expires_at", "is", null), inner("expires_at", ">", new Date(now))]))
            )
            .executeTakeFirst();

        return Number(result.numDeletedRows);
    });
}

import { getDb } from "../db/client.js";
import { MEETING_MAX_AGE_MS } from "./meetingStore.js";

export type OpponentRatingKey = { meetingId: string; personId: string };
export type OpponentRatingRow = OpponentRatingKey & { ttr: number; ratedAt?: number };

const keyOf = (key: OpponentRatingKey) => `${key.meetingId}:${key.personId}`;

// Postgres erlaubt 65535 Parameter pro Abfrage, jede Zeile braucht bis zu 4.
const CHUNK = 500;

function chunks<T>(items: T[]) {
    const result: T[][] = [];

    for (let index = 0; index < items.length; index += CHUNK) {
        result.push(items.slice(index, index + CHUNK));
    }

    return result;
}

/** Gespeicherte Gegnerwerte, Schlüssel "meetingId:personId". Fehlende Einträge fehlen in der Map. */
export async function getOpponentRatings(keys: OpponentRatingKey[]) {
    const result = new Map<string, number>();

    if (keys.length === 0) {
        return result;
    }

    try {
        for (const part of chunks(keys)) {
            const rows = await getDb()
                .selectFrom("opponent_ratings")
                .select(["meeting_id", "person_id", "ttr"])
                .where((eb) =>
                    eb(
                        eb.refTuple("meeting_id", "person_id"),
                        "in",
                        part.map((key) => eb.tuple(key.meetingId, key.personId))
                    )
                )
                .execute();

            for (const row of rows) {
                result.set(keyOf({ meetingId: row.meeting_id, personId: row.person_id }), row.ttr);
            }
        }
    } catch (error) {
        console.warn("Could not read opponent ratings from store", error);
    }

    return result;
}

/** Speichert Gegnerwerte. Ein vorhandener Wert wird nie überschrieben: der erste Stand gilt. */
export async function saveOpponentRatings(rows: OpponentRatingRow[], now = Date.now()) {
    if (rows.length === 0) {
        return;
    }

    try {
        await getDb().transaction().execute(async (trx) => {
            for (const part of chunks(rows)) {
                await trx
                    .insertInto("opponent_ratings")
                    .values(
                        part.map((row) => ({
                            meeting_id: row.meetingId,
                            person_id: row.personId,
                            ttr: Math.round(row.ttr),
                            rated_at: new Date(row.ratedAt ?? now)
                        }))
                    )
                    .onConflict((conflict) => conflict.columns(["meeting_id", "person_id"]).doNothing())
                    .execute();
            }
        });
    } catch (error) {
        console.warn("Could not write opponent ratings to store", error);
    }
}

/** Löscht Gegnerwerte, die länger als zwei Saisons zurückliegen. */
export async function purgeOldOpponentRatings(now = Date.now()): Promise<number> {
    const result = await getDb()
        .deleteFrom("opponent_ratings")
        .where("rated_at", "<", new Date(now - MEETING_MAX_AGE_MS))
        .executeTakeFirst();

    return Number(result.numDeletedRows);
}

export { keyOf as opponentRatingKey };

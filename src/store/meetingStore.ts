import { getDb } from "../db/client.js";
import { getFreshMs, MEETING_COMPLETED_FRESH_MS } from "../policies.js";
import type { MeetingLiveResponse } from "../schemas.js";

// Berichte, die länger als zwei Saisons zurückliegen, braucht keine Schätzung mehr.
export const MEETING_MAX_AGE_MS = 2 * 365 * 24 * 60 * 60 * 1000;

/**
 * Nur abgeschlossene Berichte kommen in die Ablage: laufende und geplante ändern sich noch.
 * Die Regel hängt an derselben Policy wie der Cache, damit beide dasselbe als "fertig" ansehen.
 */
export function isStorableMeeting(response: MeetingLiveResponse) {
    return (
        response.data?.is_completed === true &&
        response.data.live !== true &&
        getFreshMs("MEETING", response) === MEETING_COMPLETED_FRESH_MS
    );
}

// Die Ablage ist ein Zwischenspeicher: ein Fehler liest sich wie "nicht vorhanden", die Anfrage läuft dann
// über den Cache und myTischtennis weiter.

export async function getStoredMeeting(
    meetingId: string
): Promise<{ value: MeetingLiveResponse; fetchedAt: number } | null> {
    try {
        const row = await getDb()
            .selectFrom("meetings")
            .select(["data", "fetched_at"])
            .where("meeting_id", "=", meetingId)
            .executeTakeFirst();

        return row ? { value: row.data as MeetingLiveResponse, fetchedAt: row.fetched_at.getTime() } : null;
    } catch (error) {
        console.warn("Could not read meeting from store", error);
        return null;
    }
}

export async function storeMeeting(meetingId: string, response: MeetingLiveResponse, now = Date.now()) {
    if (!isStorableMeeting(response)) {
        return false;
    }

    try {
        await getDb()
            .insertInto("meetings")
            .values({ meeting_id: meetingId, data: JSON.stringify(response), fetched_at: new Date(now) })
            .onConflict((conflict) =>
                conflict.column("meeting_id").doUpdateSet((eb) => ({
                    data: eb.ref("excluded.data"),
                    fetched_at: eb.ref("excluded.fetched_at")
                }))
            )
            .execute();

        return true;
    } catch (error) {
        console.warn("Could not write meeting to store", error);
        return false;
    }
}

/** Welche dieser Berichte liegen in der Ablage? Eine Abfrage für alle. */
export async function getStoredMeetingIds(ids: string[]): Promise<Set<string>> {
    const found = new Set<string>();

    if (ids.length === 0) {
        return found;
    }

    try {
        const rows = await getDb().selectFrom("meetings").select("meeting_id").where("meeting_id", "in", ids).execute();

        for (const row of rows) {
            found.add(row.meeting_id);
        }
    } catch (error) {
        console.warn("Could not read meetings from store", error);
    }

    return found;
}

export async function hasStoredMeeting(meetingId: string) {
    return (await getStoredMeetingIds([meetingId])).has(meetingId);
}

export async function countStoredMeetings() {
    try {
        const row = await getDb()
            .selectFrom("meetings")
            .select((eb) => eb.fn.countAll<string>().as("n"))
            .executeTakeFirstOrThrow();

        return Number(row.n);
    } catch {
        return 0;
    }
}

/** Löscht Berichte, die länger als zwei Saisons zurückliegen. */
export async function purgeOldMeetings(now = Date.now()): Promise<number> {
    const result = await getDb()
        .deleteFrom("meetings")
        .where("fetched_at", "<", new Date(now - MEETING_MAX_AGE_MS))
        .executeTakeFirst();

    return Number(result.numDeletedRows);
}

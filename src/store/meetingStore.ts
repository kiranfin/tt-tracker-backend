import { getFreshMs, MEETING_COMPLETED_FRESH_MS } from "../policies.js";
import type { MeetingLiveResponse } from "../schemas.js";
import { getStoreDb } from "./db.js";

/**
 * Only finished reports go into the store: running and planned ones still change. The rule uses the same
 * policy as the cache so both consider the same as "done".
 */
export function isStorableMeeting(response: MeetingLiveResponse) {
    return (
        response.data?.is_completed === true &&
        response.data.live !== true &&
        getFreshMs("MEETING", response) === MEETING_COMPLETED_FRESH_MS
    );
}

export function getStoredMeeting(meetingId: string): { value: MeetingLiveResponse; fetchedAt: number } | null {
    const db = getStoreDb();

    if (!db) {
        return null;
    }

    try {
        const row = db
            .prepare("SELECT data, fetched_at FROM meetings WHERE meeting_id = ?")
            .get(meetingId) as { data: string; fetched_at: number } | undefined;

        return row ? { value: JSON.parse(row.data) as MeetingLiveResponse, fetchedAt: row.fetched_at } : null;
    } catch (error) {
        console.warn("Could not read meeting from store", error);
        return null;
    }
}

export function storeMeeting(meetingId: string, response: MeetingLiveResponse, now = Date.now()) {
    const db = getStoreDb();

    if (!db || !isStorableMeeting(response)) {
        return false;
    }

    try {
        db.prepare(
            "INSERT OR REPLACE INTO meetings (meeting_id, data, fetched_at) VALUES (?, ?, ?)"
        ).run(meetingId, JSON.stringify(response), now);

        return true;
    } catch (error) {
        console.warn("Could not write meeting to store", error);
        return false;
    }
}

export function hasStoredMeeting(meetingId: string) {
    const db = getStoreDb();

    if (!db) {
        return false;
    }

    try {
        return db.prepare("SELECT 1 FROM meetings WHERE meeting_id = ?").get(meetingId) !== undefined;
    } catch {
        return false;
    }
}

export function countStoredMeetings() {
    const db = getStoreDb();

    if (!db) {
        return 0;
    }

    try {
        return (db.prepare("SELECT count(*) AS n FROM meetings").get() as { n: number }).n;
    } catch {
        return 0;
    }
}

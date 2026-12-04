import assert from "node:assert/strict";
import { afterEach, describe, it } from "node:test";
import { getMeeting } from "../src/services/meeting.js";
import type { MeetingLiveResponse } from "../src/schemas.js";
import {
    countStoredMeetings,
    getStoredMeeting,
    getStoredMeetingIds,
    purgeOldMeetings,
    storeMeeting
} from "../src/store/meetingStore.js";
import {
    getOpponentRatings,
    opponentRatingKey,
    purgeOldOpponentRatings,
    saveOpponentRatings
} from "../src/store/opponentRatingStore.js";
import { useTestDb } from "./db.js";

function report(overrides: Record<string, unknown>) {
    return {
        data: {
            scheduled: "2026-10-24T16:30:00.000+00:00",
            team_home: "Home",
            team_guest: "Guest",
            match: [],
            ...overrides
        }
    } as unknown as MeetingLiveResponse;
}

const originalFetch = globalThis.fetch;

const getDb = useTestDb();

afterEach(() => {
    globalThis.fetch = originalFetch;
});

describe("meeting store", () => {
    it("stores completed reports", async () => {
        assert.equal(await storeMeeting("100", report({ is_completed: true })), true);

        const stored = await getStoredMeeting("100");

        assert.equal(stored?.value.data?.team_home, "Home");
        assert.equal(await countStoredMeetings(), 1);
    });

    it("ignores live and planned reports", async () => {
        assert.equal(await storeMeeting("101", report({ is_completed: false, live: true })), false);
        assert.equal(await storeMeeting("102", report({ is_completed: false })), false);
        assert.equal(await storeMeeting("103", report({ is_completed: true, live: true })), false);

        assert.equal(await countStoredMeetings(), 0);
        assert.equal(await getStoredMeeting("102"), null);
    });

    it("serves a stored report without asking myTischtennis", async () => {
        await storeMeeting("200", report({ is_completed: true }), Date.parse("2026-10-25T10:00:00Z"));

        globalThis.fetch = (() => {
            throw new Error("fetch must not be called");
        }) as typeof fetch;

        const result = await getMeeting("200");

        assert.equal(result.meta.source, "cache");
        assert.equal(result.value.data?.team_guest, "Guest");
        assert.equal(result.meta.fetchedAt, "2026-10-25T10:00:00.000Z");
    });
});

describe("opponent rating store", () => {
    it("saves values and reads them back by meeting and person", async () => {
        await saveOpponentRatings([
            { meetingId: "1", personId: "10", ttr: 1500 },
            { meetingId: "1", personId: "11", ttr: 1620 }
        ]);

        const ratings = await getOpponentRatings([
            { meetingId: "1", personId: "10" },
            { meetingId: "1", personId: "11" },
            { meetingId: "2", personId: "10" }
        ]);

        assert.equal(ratings.get(opponentRatingKey({ meetingId: "1", personId: "10" })), 1500);
        assert.equal(ratings.get(opponentRatingKey({ meetingId: "1", personId: "11" })), 1620);
        assert.equal(ratings.has(opponentRatingKey({ meetingId: "2", personId: "10" })), false);
    });

    it("never overwrites an existing value", async () => {
        await saveOpponentRatings([{ meetingId: "1", personId: "10", ttr: 1500 }]);
        await saveOpponentRatings([{ meetingId: "1", personId: "10", ttr: 1700 }]);

        const ratings = await getOpponentRatings([{ meetingId: "1", personId: "10" }]);

        assert.equal(ratings.get(opponentRatingKey({ meetingId: "1", personId: "10" })), 1500);
    });
});

describe("store queries", () => {
    it("tells which reports are stored in one query", async () => {
        await storeMeeting("a", report({ is_completed: true }));
        await storeMeeting("b", report({ is_completed: true }));

        const found = await getStoredMeetingIds(["a", "b", "c"]);

        assert.deepEqual([...found].sort(), ["a", "b"]);
        assert.equal((await getStoredMeetingIds([])).size, 0);
    });

    it("overwrites a stored report with a newer one", async () => {
        await storeMeeting("a", report({ is_completed: true, team_home: "Old" }), 1000);
        await storeMeeting("a", report({ is_completed: true, team_home: "New" }), 2000);

        const stored = await getStoredMeeting("a");

        assert.equal(stored?.value.data?.team_home, "New");
        assert.equal(stored?.fetchedAt, 2000);
        assert.equal(await countStoredMeetings(), 1);
    });

    it("reads many opponent ratings in several chunks", async () => {
        const rows = Array.from({ length: 1200 }, (_, index) => ({
            meetingId: `m${index}`,
            personId: `p${index}`,
            ttr: 1000 + index
        }));

        await saveOpponentRatings(rows);

        const ratings = await getOpponentRatings(rows);

        assert.equal(ratings.size, 1200);
        assert.equal(ratings.get(opponentRatingKey({ meetingId: "m1199", personId: "p1199" })), 2199);
    });

    it("purges reports and ratings older than two seasons", async () => {
        const now = Date.now();
        const old = now - 3 * 365 * 24 * 60 * 60 * 1000;

        await storeMeeting("old", report({ is_completed: true }), old);
        await storeMeeting("new", report({ is_completed: true }), now);
        await saveOpponentRatings([{ meetingId: "old", personId: "1", ttr: 1500, ratedAt: old }]);
        await saveOpponentRatings([{ meetingId: "new", personId: "1", ttr: 1500, ratedAt: now }]);

        assert.equal(await purgeOldMeetings(now), 1);
        assert.equal(await purgeOldOpponentRatings(now), 1);
        assert.equal(await countStoredMeetings(), 1);

        const left = await getDb().selectFrom("opponent_ratings").select("meeting_id").execute();

        assert.deepEqual(left.map((row) => row.meeting_id), ["new"]);
    });
});

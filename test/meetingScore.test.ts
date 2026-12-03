import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { describe, it } from "node:test";
import Fastify from "fastify";
import { putCached } from "../src/cache/index.js";
import { cacheKeys } from "../src/cacheKeys.js";
import { meetingRoutes } from "../src/routes/meetingRoutes.js";
import { meetingReportToApiResponse } from "../src/sources/html/meetingReport.js";
import { getMeetingScore, meetingEtag, toMeetingScore } from "../src/services/meeting.js";
import { requestContext } from "../src/requestContext.js";
import type { MeetingLiveResponse } from "../src/schemas.js";

// Gekürzter Loader einer echten Spielbericht Seite (Landesliga TTBW, 2026-11-21)
const loaderData = JSON.parse(
    readFileSync(new URL("./fixtures/meeting-report-loader.json", import.meta.url), "utf8")
) as Record<string, unknown>;

const completed = meetingReportToApiResponse(loaderData) as MeetingLiveResponse;

const player = (lastname: string, firstname = "Max") => ({ firstname, lastname, person_id: "NU1" });

// Ein laufendes Spiel: ein Doppel gewonnen, ein Einzel läuft (Satz 1:1), eines hat noch nicht begonnen.
const live = {
    data: {
        live: true,
        is_completed: false,
        scheduled: "2026-12-03T19:30:00.000+00:00",
        team_home: "Heim",
        team_guest: "Gast",
        team_home_id: "11",
        team_guest_id: "22",
        matches_home: 1,
        matches_guest: 0,
        sets_home: "3",
        sets_guest: "1",
        match: [
            {
                match_name: "D1-D2",
                game_type: "double",
                sets_home: 3,
                sets_guest: 0,
                matches_home: 1,
                matches_guest: 0,
                mm_player11: player("Muster"),
                mm_player12: player("Beispiel"),
                mm_player21: player("Gast"),
                mm_player22: player("Zwei")
            },
            {
                match_name: "1-2",
                game_type: "single",
                sets_home: 1,
                sets_guest: 1,
                matches_home: 0,
                matches_guest: 0,
                mm_player11: player("Muster"),
                mm_player21: player("Gast")
            },
            { match_name: "2-1", game_type: "single", sets_home: 0, sets_guest: 0 }
        ]
    }
} as unknown as MeetingLiveResponse;

describe("toMeetingScore", () => {
    it("reduces a completed report to the score fields", () => {
        const score = toMeetingScore(completed);

        assert.ok(score);
        assert.equal(score.live, false);
        assert.equal(score.is_completed, true);
        assert.equal(score.is_meeting_complete, true);
        assert.equal(score.team_home, "TSG 1845 Heilbronn II");
        assert.equal(score.team_guest, "SU Neckarsulm II");
        assert.equal(score.team_home_id, "3094063");
        assert.equal(score.matches_home, 9);
        assert.equal(score.matches_guest, 2);
        assert.equal(score.sets_home, 29);
        assert.equal(score.gamesTotal, 2);
        assert.equal(score.start_date, "2026-09-19T15:30:00.000+00:00");

        assert.deepEqual(score.games[0], {
            name: "D1-D2",
            type: "double",
            home: 3,
            guest: 0,
            winner: "home",
            home_players: ["Bieg", "Drauz"],
            guest_players: score.games[0]!.guest_players
        });
        assert.equal(score.games[0]!.guest_players.length, 2);
        assert.deepEqual(score.games[1]!.home_players, ["Bieg"]);
        assert.deepEqual(score.games[1]!.guest_players, ["Yao"]);
    });

    it("tells finished, running and open games apart", () => {
        const score = toMeetingScore(live);

        assert.ok(score);
        assert.equal(score.live, true);
        assert.deepEqual(
            score.games.map((game) => game.winner),
            ["home", null, null]
        );
        assert.equal(score.games[1]!.home, 1);
        assert.equal(score.games[1]!.guest, 1);
        assert.equal(score.sets_home, 3, "numeric strings become numbers");
        assert.equal(score.matches_guest, 0);
    });

    it("falls back to the sets when no game points are entered", () => {
        const score = toMeetingScore({
            data: { match: [{ sets_home: 1, sets_guest: 3 }, { sets_home: 2, sets_guest: 2 }] }
        } as unknown as MeetingLiveResponse);

        assert.deepEqual(
            score?.games.map((game) => game.winner),
            ["guest", null]
        );
    });

    it("returns null for an empty report and keeps unknown values null", () => {
        assert.equal(toMeetingScore({ data: null } as unknown as MeetingLiveResponse), null);

        const score = toMeetingScore({ data: { match: [] } } as unknown as MeetingLiveResponse);

        assert.equal(score?.live, false);
        assert.equal(score?.matches_home, null);
        assert.equal(score?.team_home, null);
        assert.equal(score?.gamesTotal, 0);
    });

    it("stays far below the size of the full report", () => {
        const fullSize = JSON.stringify(live).length;
        const scoreSize = JSON.stringify(toMeetingScore(live)).length;

        assert.ok(scoreSize < 3000, `score is ${scoreSize} bytes`);
        assert.ok(scoreSize < fullSize * 2);

        // Ein Spielbericht mit 20 Spielen (Mannschaftskampf mit Doppeln) bleibt unter 3 KB.
        const big = {
            data: {
                ...(live as { data: object }).data,
                match: Array.from({ length: 20 }, (_, i) => ({
                    match_name: `${i + 1}-${i + 2}`,
                    game_type: "single",
                    sets_home: 3,
                    sets_guest: i % 3,
                    matches_home: 1,
                    matches_guest: 0,
                    mm_player11: player("Mustermann"),
                    mm_player21: player("Beispielname")
                }))
            }
        } as unknown as MeetingLiveResponse;

        assert.ok(JSON.stringify(toMeetingScore(big)).length < 3500);
    });
});

describe("meeting score and etag routes", () => {
    async function createApp() {
        const app = Fastify();

        await app.register(meetingRoutes);

        return app;
    }

    it("serves the score from the same cache entry with the planning meta", async () => {
        putCached(cacheKeys.meetingLive("score-route"), live, 60_000);

        const app = await createApp();
        const response = await app.inject({ url: "/api/meetings/score-route/score" });
        const body = response.json();

        assert.equal(response.statusCode, 200);
        assert.equal(body.data.team_home, "Heim");
        assert.equal(body.data.gamesTotal, 3);
        assert.equal(body.meta.source, "cache");
        assert.equal(typeof body.meta.fetchedAt, "string");
        assert.equal(body.meta.cacheTtlMs, 3 * 60_000);
        assert.ok(response.body.length < 3000);

        const full = await app.inject({ url: "/api/meetings/score-route/live" });

        assert.equal(full.statusCode, 200);
        assert.equal(full.json().data.data.team_home, "Heim");

        await app.close();
    });

    it("answers a matching If-None-Match with 304 and the meta in headers", async () => {
        putCached(cacheKeys.meetingLive("etag-route"), live, 60_000);

        const app = await createApp();

        for (const path of ["score", "live"]) {
            const first = await app.inject({ url: `/api/meetings/etag-route/${path}` });
            const etag = first.headers.etag;

            assert.equal(first.statusCode, 200);
            assert.match(String(etag), /^W\/"[\w-]+"$/);

            const again = await app.inject({
                url: `/api/meetings/etag-route/${path}`,
                headers: { "if-none-match": String(etag) }
            });

            assert.equal(again.statusCode, 304, path);
            assert.equal(again.body, "");
            assert.equal(again.headers["x-tt-source"], "cache");
            assert.equal(again.headers["x-tt-cache-ttl-ms"], String(3 * 60_000));
            assert.equal(typeof again.headers["x-tt-fetched-at"], "string");

            const other = await app.inject({
                url: `/api/meetings/etag-route/${path}`,
                headers: { "if-none-match": 'W/"something-else"' }
            });

            assert.equal(other.statusCode, 200);
        }

        await app.close();
    });

    it("changes the etag only when the data changes, not the meta", async () => {
        putCached(cacheKeys.meetingLive("etag-change"), live, 60_000);

        const app = await createApp();
        const first = await app.inject({ url: "/api/meetings/etag-change/score" });

        // Neu abgelegt: anderer Abrufzeitpunkt, gleiche Daten.
        await new Promise((resolve) => setTimeout(resolve, 5));
        putCached(cacheKeys.meetingLive("etag-change"), live, 60_000);

        const second = await app.inject({ url: "/api/meetings/etag-change/score" });

        assert.equal(second.headers.etag, first.headers.etag);
        assert.notEqual(second.json().meta.fetchedAt, first.json().meta.fetchedAt);

        const changed = structuredClone(live) as unknown as { data: { matches_home: number } };

        changed.data.matches_home = 2;
        putCached(cacheKeys.meetingLive("etag-change"), changed, 60_000);

        const third = await app.inject({ url: "/api/meetings/etag-change/score" });

        assert.notEqual(third.headers.etag, first.headers.etag);

        await app.close();
    });

    it("never answers 304 while relay requests are still open", async () => {
        putCached(cacheKeys.meetingLive("etag-relay"), live, 60_000);

        const plain = await createApp();
        const first = await plain.inject({ url: "/api/meetings/etag-relay/score" });

        await plain.close();

        // Wie in server.ts: der Kontext wird im onRequest Hook gesetzt und gilt für den ganzen Request.
        const app = Fastify();

        app.addHook("onRequest", (_request, _reply, done) => {
            requestContext.run(
                {
                    requestId: "t",
                    method: "GET",
                    url: "/x",
                    ip: "10.0.0.1",
                    relay: {
                        uploader: "ip:10.0.0.1",
                        served: 0,
                        misses: [{ id: "GET /x", method: "GET", url: "https://x/x", headers: {} }]
                    }
                },
                done
            );
        });

        await app.register(meetingRoutes);

        const response = await app.inject({
            url: "/api/meetings/etag-relay/score",
            headers: { "if-none-match": String(first.headers.etag) }
        });

        assert.equal(response.statusCode, 200);
        assert.equal(response.headers.etag, undefined);

        await app.close();
    });

    it("rejects a blank meeting id", async () => {
        const app = await createApp();
        const response = await app.inject({ url: "/api/meetings/%20/score" });

        assert.equal(response.statusCode, 400);

        await app.close();
    });

    it("gives the same etag for the same data and a different one otherwise", () => {
        assert.equal(meetingEtag({ a: 1 }), meetingEtag({ a: 1 }));
        assert.notEqual(meetingEtag({ a: 1 }), meetingEtag({ a: 2 }));
        assert.equal(meetingEtag(null), meetingEtag(undefined));
    });

    it("getMeetingScore returns null data for an empty report", async () => {
        putCached(cacheKeys.meetingLive("score-empty"), { data: null }, 60_000);

        const result = await getMeetingScore("score-empty");

        assert.equal(result.value, null);
    });
});

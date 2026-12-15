import { createHash } from "node:crypto";
import { cacheKeys } from "../cacheKeys.js";
import { getMeetingLive } from "../mytt/meeting.js";
import { getFreshMs, LIVE_SERVER_FRESH_MS } from "../policies.js";
import type { MeetingLiveResponse } from "../schemas.js";
import { getRequestContext } from "../requestContext.js";
import { getStoredMeeting, storeMeeting } from "../store/meetingStore.js";
import { readByPolicy, type ServiceResult } from "./read.js";

/**
 * With relay the phone pays (freshness from the policy), otherwise the server (live matches stay fresh
 * longer).
 */
function meetingCacheTtlMs(value: MeetingLiveResponse) {
    const ttl = getFreshMs("MEETING", value);

    return !getRequestContext()?.relay && value.data?.live === true
        ? Math.max(ttl, LIVE_SERVER_FRESH_MS)
        : ttl;
}

/**
 * Match report through store and cache. The meeting route and the TTR estimate share the entry. A finished
 * report is stored permanently and never requested from myTischtennis again.
 */
export async function getMeeting(meetingId: string): Promise<ServiceResult<MeetingLiveResponse>> {
    const stored = await getStoredMeeting(meetingId);

    if (stored) {
        return {
            value: stored.value,
            meta: {
                source: "cache",
                origin: "upstream",
                fetchedAt: new Date(stored.fetchedAt).toISOString(),
                cacheTtlMs: meetingCacheTtlMs(stored.value)
            }
        };
    }

    return readByPolicy({
        kind: "MEETING",
        key: cacheKeys.meetingLive(meetingId),
        load: async () => {
            const response = await getMeetingLive({ meetingId });

            await storeMeeting(meetingId, response);

            return response;
        },
        extraMeta: (value) => ({ cacheTtlMs: meetingCacheTtlMs(value) })
    });
}

export type MeetingScoreGame = {
    name: string | null;
    type: string | null;
    // Sets won per side, null while unknown.
    home: number | null;
    guest: number | null;
    // Who won the match, null while it is open.
    winner: "home" | "guest" | null;
    // Last names only, for texts like "Match 9: Muster vs. Beispiel".
    home_players: string[];
    guest_players: string[];
};

/** Slim score for notifications and lists (under 3 KB instead of about 25 KB of the full report). */
export type MeetingScore = {
    live: boolean;
    is_completed: boolean;
    is_meeting_complete: boolean;
    scheduled: string | null;
    start_date: string | null;
    team_home: string | null;
    team_guest: string | null;
    team_home_id: string | null;
    team_guest_id: string | null;
    matches_home: number | null;
    matches_guest: number | null;
    sets_home: number | null;
    sets_guest: number | null;
    games: MeetingScoreGame[];
    gamesTotal: number;
};

// A match counts as decided after three sets won (best of 5) if myTT enters no win.
const SETS_TO_WIN = 3;

function toNumber(value: unknown): number | null {
    if (value === null || value === undefined || value === "") {
        return null;
    }

    const parsed = Number(value);

    return Number.isFinite(parsed) ? parsed : null;
}

function toText(value: unknown): string | null {
    if (typeof value === "string") {
        return value.trim() || null;
    }

    return typeof value === "number" ? String(value) : null;
}

function lastNames(...players: unknown[]): string[] {
    return players.flatMap((player) => {
        const lastname = (player as { lastname?: unknown } | null | undefined)?.lastname;

        return typeof lastname === "string" && lastname.trim() ? [lastname.trim()] : [];
    });
}

function gameWinner(game: Record<string, unknown>, home: number | null, guest: number | null) {
    // Entered match points (1:0) are more reliable than the sets, also for walkovers.
    const pointsHome = toNumber(game.matches_home);
    const pointsGuest = toNumber(game.matches_guest);

    if (pointsHome !== null && pointsGuest !== null && pointsHome !== pointsGuest) {
        return pointsHome > pointsGuest ? "home" : "guest";
    }

    if (home !== null && guest !== null && home !== guest) {
        if (home >= SETS_TO_WIN) {
            return "home";
        }

        if (guest >= SETS_TO_WIN) {
            return "guest";
        }
    }

    return null;
}

export function toMeetingScore(value: MeetingLiveResponse): MeetingScore | null {
    const data = value.data;

    if (!data) {
        return null;
    }

    const games = (data.match ?? []).map((raw): MeetingScoreGame => {
        const game = raw as Record<string, unknown>;
        const home = toNumber(game.sets_home);
        const guest = toNumber(game.sets_guest);

        return {
            name: toText(game.match_name),
            type: toText(game.game_type),
            home,
            guest,
            winner: gameWinner(game, home, guest),
            home_players: lastNames(game.mm_player11, game.mm_player12),
            guest_players: lastNames(game.mm_player21, game.mm_player22)
        };
    });

    const extra = data as Record<string, unknown>;

    return {
        live: data.live === true,
        is_completed: data.is_completed === true,
        is_meeting_complete: extra.is_meeting_complete === true,
        scheduled: toText(data.scheduled),
        start_date: toText(extra.start_date),
        team_home: toText(data.team_home),
        team_guest: toText(data.team_guest),
        team_home_id: toText(extra.team_home_id),
        team_guest_id: toText(extra.team_guest_id),
        matches_home: toNumber(data.matches_home),
        matches_guest: toNumber(data.matches_guest),
        sets_home: toNumber(data.sets_home),
        sets_guest: toNumber(data.sets_guest),
        games,
        gamesTotal: games.length
    };
}

/** Like getMeeting, but only the score. Same cache entry, so no additional myTT fetch. */
export async function getMeetingScore(
    meetingId: string
): Promise<ServiceResult<MeetingScore | null>> {
    const { value, meta } = await getMeeting(meetingId);

    return { value: toMeetingScore(value), meta };
}

/**
 * Weak ETag over the data without `meta`: it only changes when the state really changes, not with every new
 * fetch time.
 */
export function meetingEtag(data: unknown): string {
    const hash = createHash("sha1").update(JSON.stringify(data ?? null)).digest("base64url");

    return `W/"${hash.slice(0, 22)}"`;
}

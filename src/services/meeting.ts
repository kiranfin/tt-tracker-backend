import { createHash } from "node:crypto";
import { cacheKeys } from "../cacheKeys.js";
import { getMeetingLive } from "../mytt/meeting.js";
import { getFreshMs, LIVE_SERVER_FRESH_MS } from "../policies.js";
import type { MeetingLiveResponse } from "../schemas.js";
import { getRequestContext } from "../requestContext.js";
import { getStoredMeeting, storeMeeting } from "../store/meetingStore.js";
import { readByPolicy, type ServiceResult } from "./read.js";

/** Mit Relay zahlt das Handy (Frische aus der Policy), sonst der Server (Live Spiele bleiben länger frisch). */
function meetingCacheTtlMs(value: MeetingLiveResponse) {
    const ttl = getFreshMs("MEETING", value);

    return !getRequestContext()?.relay && value.data?.live === true
        ? Math.max(ttl, LIVE_SERVER_FRESH_MS)
        : ttl;
}

/**
 * Spielbericht über Ablage und Cache. Die Meeting Route und die TTR Schätzung teilen sich den Eintrag.
 * Ein abgeschlossener Bericht liegt dauerhaft in der Ablage und wird nie wieder bei myTischtennis
 * angefragt.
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
    // Gewonnene Sätze je Seite, null solange unbekannt.
    home: number | null;
    guest: number | null;
    // Wer das Spiel gewonnen hat, null solange es offen ist.
    winner: "home" | "guest" | null;
    // Nur Nachnamen, für Texte wie "Spiel 9: Muster gegen Beispiel".
    home_players: string[];
    guest_players: string[];
};

/** Schlanker Spielstand für Benachrichtigungen und Listen (unter 3 KB statt rund 25 KB des vollen Berichts). */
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

// Ein Spiel gilt nach drei gewonnenen Sätzen als entschieden (Best of 5), falls myTT keinen Sieg einträgt.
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
    // Eingetragene Spielpunkte (1:0) sind verlässlicher als die Sätze, auch bei kampflosen Spielen.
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

/** Wie getMeeting, aber nur der Spielstand. Gleicher Cache Eintrag, also kein zusätzlicher myTT Abruf. */
export async function getMeetingScore(
    meetingId: string
): Promise<ServiceResult<MeetingScore | null>> {
    const { value, meta } = await getMeeting(meetingId);

    return { value: toMeetingScore(value), meta };
}

/**
 * Schwacher ETag über die Daten ohne `meta`: er ändert sich nur, wenn sich der Stand wirklich ändert,
 * nicht mit jedem neuen Abrufzeitpunkt.
 */
export function meetingEtag(data: unknown): string {
    const hash = createHash("sha1").update(JSON.stringify(data ?? null)).digest("base64url");

    return `W/"${hash.slice(0, 22)}"`;
}

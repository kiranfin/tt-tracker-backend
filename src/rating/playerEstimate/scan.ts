import { getClubScheduleMeetings } from "../../services/club.js";
import { asNullableString } from "../../mytt/values.js";
import { LocalRateLimitError, UpstreamChallengeError, UpstreamRateLimitError } from "../../upstream/errors.js";

export const DAY_MS = 24 * 60 * 60 * 1000;

/**
 * myTischtennis is throttling right now or the breaker is open. Then not single reports are missing but all
 * further ones: an estimate from that would be incomplete and would hide the last good one for 30 minutes.
 * Better to abort, then the cache serves the previous estimate as stale.
 */
export function isTemporarilyBlocked(error: unknown) {
    return (
        error instanceof LocalRateLimitError ||
        error instanceof UpstreamRateLimitError ||
        error instanceof UpstreamChallengeError
    );
}

/**
 * Splits the past meetings (newest first): stored ones cost nothing and all come along, of the missing ones
 * at most `budget` are loaded, the newest. `pending` is the number of missing ones that remain afterwards.
 */
export function planMeetingScan<T extends { id: string }>(
    pastMeetings: T[],
    isStored: (meetingId: string) => boolean,
    budget: number
) {
    const fromStore: T[] = [];
    const missing: T[] = [];

    for (const meeting of pastMeetings) {
        (isStored(meeting.id) ? fromStore : missing).push(meeting);
    }

    const toLoad = missing.slice(0, Math.max(0, budget));

    return { fromStore, toLoad, pending: missing.length - toLoad.length };
}

export type PastMeeting = {
    id: string;
    timestamp: number;
    homeTeamId: string | null;
    awayTeamId: string | null;
};

/**
 * Which matches of the club come into question for the player, in the order they are loaded. If his team is
 * still unknown it stays newest first. Otherwise his team's matches come first (complete), then only the
 * newest `maxOtherTeam` of the other teams, since he only shows up there as a substitute. Matches without a
 * team ID count as his own to be safe.
 */
export function prioritizeMeetings<T extends Pick<PastMeeting, "homeTeamId" | "awayTeamId">>(
    candidates: T[],
    ownTeamIds: ReadonlySet<string>,
    maxOtherTeam: number
): T[] {
    if (ownTeamIds.size === 0) {
        return candidates;
    }

    const own: T[] = [];
    const other: T[] = [];

    for (const meeting of candidates) {
        const ids = [meeting.homeTeamId, meeting.awayTeamId].filter((id): id is string => id !== null);
        const isOwn = ids.length === 0 || ids.some((id) => ownTeamIds.has(id));

        (isOwn ? own : other).push(meeting);
    }

    return [...own, ...other.slice(0, Math.max(0, maxOtherTeam))];
}

// Past reports that are not finished or cannot be loaded (rescheduled, not entered yet). Otherwise they would
// use up the budget of the newest reports on every request and block the older ones.
export const UNFINISHED_RETRY_MS = 60 * 60 * 1000;

export const unfinishedMeetings = new Map<string, number>();

export function isSkippedForNow(meetingId: string, now: number) {
    const retryAt = unfinishedMeetings.get(meetingId);

    if (retryAt === undefined) {
        return false;
    }

    if (now >= retryAt) {
        unfinishedMeetings.delete(meetingId);
        return false;
    }

    return true;
}

function meetingTimestamp(meeting: Record<string, unknown>) {
    const timestamp = typeof meeting.date === "string" ? Date.parse(meeting.date) : Number.NaN;

    return Number.isFinite(timestamp) ? timestamp : null;
}

function teamId(value: unknown) {
    return typeof value === "string" || typeof value === "number" ? String(value) : null;
}

/** Vergangene Spiele des Vereins, neueste zuerst. */
export function getPastMeetingIds(schedule: Parameters<typeof getClubScheduleMeetings>[0], now: number): PastMeeting[] {
    return getClubScheduleMeetings(schedule)
        .map((meeting) => ({
            id: asNullableString(meeting.meeting_id) ?? "",
            timestamp: meetingTimestamp(meeting),
            homeTeamId: teamId(meeting.team_home_id),
            awayTeamId: teamId(meeting.team_away_id)
        }))
        .filter((item): item is PastMeeting => item.id !== "" && item.timestamp !== null && item.timestamp < now)
        .sort((left, right) => right.timestamp - left.timestamp);
}

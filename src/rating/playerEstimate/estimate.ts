import { TTR_ESTIMATE } from "../../constants.js";
import { getClubPlayerList, getClubScheduleData } from "../../services/club.js";
import { getMeeting } from "../../services/meeting.js";
import { lookupPublicPlayer } from "../../services/rating.js";
import { normalizePlayerId, toPublicRating, type PlayerRating } from "../../mytt/rating.js";
import { asNullableNumber } from "../../mytt/values.js";
import { getStoredMeetingIds, hasStoredMeeting } from "../../store/meetingStore.js";
import { getOpponentRatings, opponentRatingKey, saveOpponentRatings, type OpponentRatingRow } from "../../store/opponentRatingStore.js";
import { runInBackground } from "../../upstream/priority.js";
import { getCurrentSeasonSegment, getDefaultSeasonDates } from "../../utils/season.js";
import { buildTimeline, type EstimatedEvent, type RatedSingle } from "../estimate.js";
import { BASE_K } from "../formula.js";
import { extractPlayerSingles, getPlayerSide, type PlayerSingle } from "../playerMatches.js";
import { isTemporarilyBlocked, getPastMeetingIds, isSkippedForNow, prioritizeMeetings, planMeetingScan, unfinishedMeetings, UNFINISHED_RETRY_MS, DAY_MS } from "./scan.js";

export type PlayerTtrEstimate = {
    nuid: string;
    available: boolean;
    /** Public value from the club list, starting point of the estimate. */
    publicRating: PlayerRating | null;
    /** "estimated" if matches after the public state were added, otherwise "public". */
    rating: PlayerRating | null;
    /** Oldest single first. */
    events: EstimatedEvent[];
    coverage: {
        meetingsTotal: number;
        meetingsScanned: number;
        singlesFound: number;
        singlesRated: number;
        /** Singles whose opponent had no public value in the club list. */
        singlesUnrated: number;
        truncated: boolean;
        /**
         * Reports and singles this request did not manage because of its budget. If the value is greater than
         * 0 the estimate is incomplete and the next call continues.
         */
        pending: number;
    };
    assumptions: {
        k: number;
        lagDays: number;
    };
};

async function mapWithConcurrency<T, R>(
    items: T[],
    limit: number,
    task: (item: T) => Promise<R>
): Promise<R[]> {
    const results: R[] = new Array<R>(items.length);
    let next = 0;

    async function worker() {
        while (next < items.length) {
            const index = next;
            next += 1;
            results[index] = await task(items[index]);
        }
    }

    await Promise.all(Array.from({ length: Math.min(limit, items.length) }, worker));

    return results;
}

/**
 * Opponent values per single (key from `keyOf`). Stored values stay as they were at the first rating. Only
 * for singles without a stored value the (cached) club lists are loaded and the found values are stored right
 * away. `deferred` counts singles whose club only gets its turn at the next call because of the upper limit.
 */
async function loadOpponentRatings(singles: PlayerSingle[]) {
    const keyOf = (single: PlayerSingle) =>
        opponentRatingKey({
            meetingId: single.meetingId,
            personId: normalizePlayerId(single.opponent.personId)
        });

    const ratings = await getOpponentRatings(
        singles.map((single) => ({
            meetingId: single.meetingId,
            personId: normalizePlayerId(single.opponent.personId)
        }))
    );

    const open = singles.filter((single) => !ratings.has(keyOf(single)));
    const clubs = new Map<string, { organization: string; clubNumber: string; clubName?: string }>();

    for (const single of open) {
        const { organization, clubNumber, clubName } = single.opponent;

        if (organization && clubNumber) {
            clubs.set(`${organization}:${clubNumber}`, {
                organization: organization.toUpperCase(),
                clubNumber,
                clubName: clubName ?? undefined
            });
        }
    }

    const allClubs = [...clubs.entries()];
    const wanted = allClubs.slice(0, TTR_ESTIMATE.MAX_OPPONENT_CLUBS);
    const deferredClubs = new Set(allClubs.slice(TTR_ESTIMATE.MAX_OPPONENT_CLUBS).map(([key]) => key));
    const current = new Map<string, number>();

    await mapWithConcurrency(wanted, TTR_ESTIMATE.CONCURRENCY, ([, club]) =>
        runInBackground(async () => {
            try {
                const list = await getClubPlayerList(club);

                for (const player of list.value.data) {
                    const ttr = asNullableNumber(player.ttr);
                    const id = normalizePlayerId(player.person_id);

                    if (ttr !== null && id) {
                        current.set(id, ttr);
                    }
                }
            } catch (error) {
                if (isTemporarilyBlocked(error)) throw error;

                // A club without a list only leaves its players as "without value".
            }
        })
    );

    const fresh: OpponentRatingRow[] = [];
    let deferred = 0;

    for (const single of open) {
        const personId = normalizePlayerId(single.opponent.personId);
        const ttr = current.get(personId);

        if (ttr !== undefined) {
            ratings.set(keyOf(single), ttr);
            fresh.push({ meetingId: single.meetingId, personId, ttr });
        } else if (
            single.opponent.organization &&
            single.opponent.clubNumber &&
            deferredClubs.has(`${single.opponent.organization}:${single.opponent.clubNumber}`)
        ) {
            deferred += 1;
        }
    }

    await saveOpponentRatings(fresh);

    return { ratings, keyOf, deferred };
}

export async function estimatePlayerTtr(params: {
    nuid: string;
    organization?: string;
    clubNumber?: string;
    clubName?: string;
    /** Name of the player to find the club when it is not given. */
    name?: string;
    now?: number;
}): Promise<PlayerTtrEstimate> {
    const now = params.now ?? Date.now();
    const lagDays = TTR_ESTIMATE.PUBLIC_RATING_LAG_DAYS;

    const empty = (publicRating: PlayerRating | null, coverage?: Partial<PlayerTtrEstimate["coverage"]>) => ({
        nuid: params.nuid,
        available: publicRating !== null,
        publicRating,
        rating: publicRating,
        events: [],
        coverage: {
            meetingsTotal: 0,
            meetingsScanned: 0,
            singlesFound: 0,
            singlesRated: 0,
            singlesUnrated: 0,
            truncated: false,
            pending: 0,
            ...coverage
        },
        assumptions: { k: BASE_K, lagDays }
    });

    const hit = await lookupPublicPlayer({
        nuid: params.nuid,
        name: params.name,
        organization: params.organization,
        clubNumber: params.clubNumber,
        clubName: params.clubName
    });

    const publicRating = hit ? toPublicRating(hit.player, String(hit.meta.fetchedAt)) : null;

    if (!hit || !publicRating) {
        return empty(null);
    }

    const club = hit.club;

    const season = getCurrentSeasonSegment(new Date(now));
    const { dateStart, dateEnd } = getDefaultSeasonDates(season);

    const schedule = await getClubScheduleData({
        organization: club.organization,
        clubNumber: club.clubNumber,
        season,
        clubSlug: "x",
        dateStart,
        dateEnd
    });

    const pastMeetings = getPastMeetingIds(schedule.value, now);
    const candidates = pastMeetings
        .slice(0, TTR_ESTIMATE.MAX_MEETINGS)
        .filter((meeting) => !isSkippedForNow(meeting.id, now));

    // 1. Stored reports cost no upstream request. They reveal the team(s) of the player.
    const storedIds = await getStoredMeetingIds(candidates.map((meeting) => meeting.id));
    const stored = candidates.filter((meeting) => storedIds.has(meeting.id));
    const ownTeamIds = new Set<string>();

    const storedReports = await mapWithConcurrency(stored, TTR_ESTIMATE.CONCURRENCY, async (meeting) => {
        try {
            const report = await getMeeting(meeting.id);
            const data = report.value.data;

            if (!data) return [];

            const side = getPlayerSide(data, params.nuid);
            const ownTeamId = side === "home" ? meeting.homeTeamId : side === "guest" ? meeting.awayTeamId : null;

            if (ownTeamId) ownTeamIds.add(ownTeamId);

            return extractPlayerSingles(data, meeting.id, params.nuid);
        } catch (error) {
            if (isTemporarilyBlocked(error)) throw error;

            return [];
        }
    });

    // 2. Missing reports: first the matches of his team, then only a few of the others, at most
    // MAX_NEW_MEETINGS per request.
    const ordered = prioritizeMeetings(candidates, ownTeamIds, TTR_ESTIMATE.MAX_OTHER_TEAM_MEETINGS);
    const plan = planMeetingScan(ordered, (id) => storedIds.has(id), TTR_ESTIMATE.MAX_NEW_MEETINGS);

    const loadedReports = await mapWithConcurrency(plan.toLoad, TTR_ESTIMATE.CONCURRENCY, (meeting) =>
        runInBackground(async () => {
            try {
                const report = await getMeeting(meeting.id);

                // Not stored does not mean not finished: do not retry on every request.
                if (!(await hasStoredMeeting(meeting.id))) {
                    unfinishedMeetings.set(meeting.id, now + UNFINISHED_RETRY_MS);
                }

                return report.value.data ? extractPlayerSingles(report.value.data, meeting.id, params.nuid) : [];
            } catch (error) {
                if (isTemporarilyBlocked(error)) throw error;

                unfinishedMeetings.set(meeting.id, now + UNFINISHED_RETRY_MS);

                return [];
            }
        })
    );

    const scanned = [...stored, ...plan.toLoad];
    const singles = [...storedReports, ...loadedReports].flat();
    const opponents = await loadOpponentRatings(singles);

    const rated: RatedSingle[] = [];

    for (const single of singles) {
        const opponentTtr = opponents.ratings.get(opponents.keyOf(single));

        if (opponentTtr !== undefined) {
            rated.push({ ...single, opponentTtr });
        }
    }

    const timeline = buildTimeline({
        publicValue: publicRating.value,
        publicAsOf: now - lagDays * DAY_MS,
        singles: rated
    });

    return {
        nuid: params.nuid,
        available: true,
        publicRating,
        rating: {
            value: timeline.current,
            source: timeline.adjustedForward ? "estimated" : "public",
            asOf: new Date(now).toISOString()
        },
        events: timeline.events,
        coverage: {
            meetingsTotal: pastMeetings.length,
            meetingsScanned: scanned.length,
            singlesFound: singles.length,
            singlesRated: rated.length,
            singlesUnrated: singles.length - rated.length,
            truncated: pastMeetings.length > scanned.length,
            pending: plan.pending + opponents.deferred
        },
        assumptions: { k: BASE_K, lagDays }
    };
}

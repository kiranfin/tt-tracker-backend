import { config } from "./config.js";
import type {
    AndroRankingChunk,
    ClubPlayersResponse,
    ClubScheduleResponse,
    LeagueScheduleResponse,
    LeagueTableResponse,
    MeetingLiveResponse,
    TeamBalancesResponse,
    TeamScheduleResponse
} from "./schemas.js";
import {
    clubScheduleDates,
    getMatchWindow,
    leagueScheduleDates,
    parseMeetingStart,
    teamScheduleDates,
    type MatchWindow
} from "./sources/scheduleDates.js";
import {
    isEmptyClubSchedule,
    isEmptyLeagueSchedule,
    isEmptyLeagueTable,
    isEmptyTeamBalances,
    isEmptyTeamSchedule
} from "./sources/validate.js";

const SECOND = 1000;
const MINUTE = 60 * SECOND;
const HOUR = 60 * MINUTE;
const DAY = 24 * HOUR;

/** Check empty tables and schedules (season not started yet or format moved) again quickly. */
export const EMPTY_RESULT_FRESH_MS = 2 * MINUTE;

/** Finished match reports no longer change, they are additionally stored permanently in the store. */
export const MEETING_COMPLETED_FRESH_MS = 7 * DAY;

/**
 * If the server pays for the fetch itself (no device relay), a running match may stay that long. With relay
 * the phone pays, where the minute from the policy still applies.
 */
export const LIVE_SERVER_FRESH_MS = 3 * MINUTE;

/** Never shorter than this, even if the next appointment ends soon. */
const MIN_SCHEDULE_FRESH_MS = 5 * MINUTE;

/** If an appointment is running, check regularly until the results are entered. */
const LIVE_WINDOW_FRESH_MS = 10 * MINUTE;

export type Priority = "interactive" | "background";

/** Extra knowledge when computing freshness that is not in the loaded value. */
export type FreshContext = {
    now?: number;
    // Appointment window from the cached schedule (for table and balances, whose data contain no
    // appointments).
    matchWindow?: MatchWindow | null;
};

/**
 * Schedule-based refresh: the data only changes when matches are played. So the entry is valid until the end
 * of the next match date (start plus 3 hours), at most `max`. While a match date is running, it is checked
 * every 10 minutes. Without further dates in the data `max` applies.
 */
export type ScheduleFreshness<T> = {
    max: number;
    // Dates from the value itself. If missing, the window comes from FreshContext.matchWindow.
    dates?: (value: T) => unknown[];
};

/**
 * How long a data kind is valid. The only place for TTLs: services read them here, never from routes.
 * - fresh: how long the entry comes straight from the cache. A function decides by the value. With `schedule` it is the value as long as no appointment window is known.
 * - isEmpty + emptyFresh: an empty result (season not started) is kept shorter.
 * - staleMax: how long an expired entry is good as a fallback when myTT does not answer, and for stale-while-revalidate.
 * - swr: serve expired entries immediately and refresh them in the background. Off for data that must be right while waiting for the fetch (running matches).
 * - priority: queue priority of the load. Users go before background work.
 */
export type Policy<T> = {
    fresh: number | ((value: T, now: number) => number);
    schedule?: ScheduleFreshness<T>;
    isEmpty?: (value: T) => boolean;
    emptyFresh?: number;
    staleMax: number;
    swr: boolean;
    priority: Priority;
    // May be refetched early when a relay request asks for a maximum age (x-tt-max-age).
    refreshable?: boolean;
    // An entry counts as fresh for at least this long (from the fetch) when the server pays for the fetch
    // itself, i.e. without device relay. Gets the current (also expired) value, undefined means: no
    // extension.
    serverFresh?: (value: T, now: number) => number | undefined;
};

function policy<T>(
    fresh: Policy<T>["fresh"],
    options: Partial<Omit<Policy<T>, "fresh">> = {}
): Policy<T> {
    const longestFresh = Math.max(
        typeof fresh === "number" ? fresh : 0,
        options.schedule?.max ?? 0
    );

    return {
        fresh,
        // At least the global upper limit, for data that stays valid very long twice the freshness.
        staleMax: Math.max(config.cache.staleMaxAgeMs, 2 * longestFresh),
        swr: true,
        priority: "interactive",
        ...options
    };
}

function meetingFreshMs(value: MeetingLiveResponse, now: number) {
    const data = value.data;

    if (data?.live === true) {
        return MINUTE;
    }

    if (data?.is_completed === true) {
        return MEETING_COMPLETED_FRESH_MS;
    }

    // Scheduled: until the start. At least 2 minutes, at most one day in case the appointment is moved.
    const start = parseMeetingStart(data?.scheduled);

    if (start !== null && start > now) {
        return Math.min(DAY, Math.max(2 * MINUTE, start - now));
    }

    return 2 * MINUTE;
}

export const DATA_POLICIES = {
    // Suche
    PLAYER_SEARCH: policy<unknown>(DAY),
    CLUB_SEARCH: policy<unknown>(DAY),

    // Players (the personal TTR paths go away with phase 4)
    PLAYER_TTR: policy<unknown>(30 * MINUTE, { swr: false }),
    PLAYER_TTR_HISTORY: policy<unknown>(HOUR, { swr: false }),
    // Incomplete estimate (pending): cache only briefly, the next call loads the next stage.
    PLAYER_TTR_ESTIMATE: policy<{ coverage: { pending: number } }>(30 * MINUTE, {
        isEmpty: (estimate) => estimate.coverage.pending > 0,
        swr: false
    }),
    PLAYER_CLUB: policy<unknown>(12 * HOUR, { isEmpty: (club) => club === null }),

    // Vereine
    CLUB_TEAMS: policy<unknown>(12 * HOUR),
    // Team lineup, only an intermediate store of the HTML fallback of the team players. Short, so a freshly
    // released second-half lineup or a late registration arrives soon, long enough for all teams of a club.
    CLUB_LINEUP: policy<unknown>(HOUR),
    // Addresses, venues and board members rarely change.
    CLUB_INFO: policy<unknown>(12 * HOUR),
    // Club logos (layout loader), almost never change.
    CLUB_HEAD: policy<unknown>(30 * DAY),
    CLUB_SCHEDULE: policy<ClubScheduleResponse>(HOUR, {
        schedule: { max: 12 * HOUR, dates: clubScheduleDates },
        isEmpty: isEmptyClubSchedule,
        refreshable: true
    }),
    CLUB_PLAYERS: policy<ClubPlayersResponse>(6 * HOUR, {
        isEmpty: (list) => list.data.length === 0,
        refreshable: true
    }),
    // Resolved Andro club number (click-TT number to Andro number).
    ANDRO_CLUB_NR: policy<string>(30 * DAY),

    // Andro ranking (Q-TTR), one fetch with up to 100 rows per filter and section. Also the tie groups for
    // the section around the own placement. An empty fetch (e.g. a group without players or a hiccup at myTT)
    // is checked again after 30 minutes, not after 12 hours.
    ANDRO_RANKING: policy<AndroRankingChunk>(12 * HOUR, {
        isEmpty: (chunk) => chunk.entries.length === 0,
        emptyFresh: 30 * MINUTE,
        refreshable: true
    }),

    // Ligen
    LEAGUE_REGIONS: policy<{ regions: unknown[] }>(7 * DAY, {
        isEmpty: (value) => value.regions.length === 0
    }),
    LEAGUE_CLASSES: policy<{ classes: unknown[] }>(7 * DAY, {
        isEmpty: (value) => value.classes.length === 0
    }),
    // The table contains no appointments, the window comes from the cached league schedule.
    LEAGUE_TABLE: policy<LeagueTableResponse>(15 * MINUTE, {
        schedule: { max: DAY },
        isEmpty: isEmptyLeagueTable,
        refreshable: true
    }),
    LEAGUE_SCHEDULE: policy<LeagueScheduleResponse>(HOUR, {
        schedule: { max: DAY, dates: leagueScheduleDates },
        isEmpty: isEmptyLeagueSchedule,
        refreshable: true
    }),

    // Mannschaften
    TEAM_PLAYERS: policy<unknown>(6 * HOUR),
    TEAM_SIMPLE_SCHEDULE: policy<unknown>(HOUR),
    TEAM_INFOS: policy<unknown>(12 * HOUR),
    TEAM_SCHEDULE: policy<TeamScheduleResponse>(5 * MINUTE, {
        schedule: { max: DAY, dates: teamScheduleDates },
        isEmpty: isEmptyTeamSchedule,
        refreshable: true
    }),
    // Balances: the window comes from the cached team schedule.
    TEAM_BALANCES: policy<TeamBalancesResponse>(5 * MINUTE, {
        schedule: { max: DAY },
        isEmpty: isEmptyTeamBalances,
        refreshable: true
    }),

    // Spielberichte: live, geplant und abgeschlossen haben verschiedene Laufzeiten.
    MEETING: policy<MeetingLiveResponse>(meetingFreshMs, {
        swr: false,
        serverFresh: (value) => (value.data?.live === true ? LIVE_SERVER_FRESH_MS : undefined)
    }),

    // Veranstaltungen
    EVENTS_LIST: policy<unknown>(30 * MINUTE),
    EVENTS_DETAIL: policy<unknown>(HOUR)
} satisfies Record<string, Policy<never>>;

export type DataKind = keyof typeof DATA_POLICIES;

function scheduleFreshMs<T>(schedule: ScheduleFreshness<T>, window: MatchWindow, now: number) {
    if (window.activeNow) {
        return LIVE_WINDOW_FRESH_MS;
    }

    if (window.nextEnd === null) {
        return schedule.max;
    }

    return Math.min(schedule.max, Math.max(MIN_SCHEDULE_FRESH_MS, window.nextEnd - now));
}

/** Fresh duration for a loaded value, empty results shortened. */
export function getFreshMs<T>(kind: DataKind, value: T, context: FreshContext = {}): number {
    const entry = DATA_POLICIES[kind] as Policy<T>;
    const now = context.now ?? Date.now();
    let fresh = typeof entry.fresh === "function" ? entry.fresh(value, now) : entry.fresh;

    if (entry.schedule) {
        const window = entry.schedule.dates
            ? getMatchWindow(entry.schedule.dates(value), now)
            : context.matchWindow;

        if (window) {
            fresh = scheduleFreshMs(entry.schedule, window, now);
        }
    }

    if (entry.isEmpty?.(value)) {
        return Math.min(fresh, entry.emptyFresh ?? EMPTY_RESULT_FRESH_MS);
    }

    return fresh;
}

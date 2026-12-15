import { writeJsonLog } from "../fileLogger.js";
import type {
    ClubScheduleResponse,
    LeagueScheduleResponse,
    LeagueTableResponse,
    TeamBalancesResponse,
    TeamScheduleResponse
} from "../schemas.js";
import { UpstreamFormatError } from "../upstream/errors.js";
import { asUnknownArray, clubScheduleEntries, DATE_KEY } from "../utils/clubSchedule.js";

/**
 * Plausibility check after the schema. The schema accepts almost everything (all fields optional), so an empty or shifted response would be "valid". Here are the rules that always hold for real data. A violation means: the format changed, not the data.
 *
 * Hard rules throw UpstreamFormatError (the caller falls back to another source or the stale cache). Soft rules (e.g. penalty points) are only logged.
 */

const MAX_ISSUES = 10;

function isRecord(value: unknown): value is Record<string, unknown> {
    return typeof value === "object" && value !== null && !Array.isArray(value);
}

function toNumber(value: unknown): number | null {
    if (typeof value === "number") {
        return Number.isFinite(value) ? value : null;
    }

    if (typeof value === "string" && /^-?\d+$/.test(value.trim())) {
        return Number(value);
    }

    return null;
}

function hasText(value: unknown): boolean {
    return typeof value === "string" && value.trim().length > 0;
}

function warn(source: string, issues: string[]) {
    if (issues.length > 0) {
        void writeJsonLog("plausibility_warning", {
            source,
            issues: issues.slice(0, MAX_ISSUES)
        });
    }
}

function failIfAny(source: string, issues: string[]) {
    if (issues.length > 0) {
        throw new UpstreamFormatError(source, issues.slice(0, MAX_ISSUES));
    }
}

export function validateLeagueTable<T extends LeagueTableResponse>(table: T, source: string): T {
    const issues: string[] = [];
    const warnings: string[] = [];

    if (table.data.length === 0) {
        issues.push("table has no rows");
    }

    table.data.forEach((row, index) => {
        const label = `row ${index + 1}`;

        if (!hasText(row.team_name)) {
            issues.push(`${label}: team_name is missing`);
        }

        // Excluded teams appear in the table without a rank.
        if (row.is_excluded !== true && toNumber(row.table_rank) === null) {
            issues.push(`${label}: table_rank is not a number`);
        }

        const count = toNumber(row.meetings_count);
        const won = toNumber(row.meetings_won);
        const tie = toNumber(row.meetings_tie);
        const lost = toNumber(row.meetings_lost);

        if (count !== null && won !== null && tie !== null && lost !== null && won + tie + lost !== count) {
            issues.push(`${label}: S + U + N (${won + tie + lost}) differs from Beg. (${count})`);
        }

        // Penalty points shift the points, so only a warning.
        const pointsWon = toNumber(row.points_won);

        if (won !== null && tie !== null && pointsWon !== null && pointsWon !== 2 * won + tie) {
            warnings.push(`${label}: points_won (${pointsWon}) differs from 2*S + U (${2 * won + tie})`);
        }
    });

    warn(source, warnings);
    failIfAny(source, issues);

    return table;
}

function checkMeetings(meetings: unknown[], source: string) {
    const issues: string[] = [];

    meetings.forEach((meeting, index) => {
        const label = `meeting ${index + 1}`;

        if (!isRecord(meeting)) {
            issues.push(`${label}: is not an object`);
            return;
        }

        if (!hasText(meeting.date)) {
            issues.push(`${label}: date is missing`);
        }

        if (!hasText(meeting.team_home) && !hasText(meeting.team_away)) {
            issues.push(`${label}: team_home and team_away are missing`);
        }
    });

    failIfAny(source, issues);
}

// [{ "2025-10-04": [meeting, ...] }, ...] to a flat list.
export function flattenDateGroups(groups: unknown): unknown[] {
    if (!Array.isArray(groups)) {
        return [];
    }

    return groups.flatMap((group) =>
        isRecord(group) ? Object.values(group).flatMap(asUnknownArray) : []
    );
}

export function validateMeetings(meetings: unknown[], source: string) {
    checkMeetings(meetings, source);
}

export function validateLeagueSchedule<T extends LeagueScheduleResponse>(value: T, source: string): T {
    checkMeetings(flattenDateGroups(value.data?.meetings), source);

    return value;
}

export function validateTeamSchedule<T extends TeamScheduleResponse>(value: T, source: string): T {
    const excerpt = value.data?.meetings_excerpt;

    checkMeetings(flattenDateGroups(excerpt?.meetings), source);

    return value;
}

export function validateClubSchedule<T extends ClubScheduleResponse>(value: T, source: string): T {
    const data = value.data as Record<string, unknown>;

    checkMeetings(clubScheduleEntries(data), source);

    return value;
}

/** Empty schedules and tables are valid (season not started) but should not be cached for long. */
export function isEmptyLeagueTable(table: LeagueTableResponse): boolean {
    return table.data.length === 0;
}

export function isEmptyLeagueSchedule(value: LeagueScheduleResponse): boolean {
    return flattenDateGroups(value.data?.meetings).length === 0;
}

export function isEmptyTeamSchedule(value: TeamScheduleResponse): boolean {
    return flattenDateGroups(value.data?.meetings_excerpt?.meetings).length === 0;
}

export function isEmptyClubSchedule(value: ClubScheduleResponse): boolean {
    const data = value.data as Record<string, unknown>;

    return (
        (!Array.isArray(data.meetings) || data.meetings.length === 0) &&
        !Object.entries(data).some(([key, list]) => DATE_KEY.test(key) && Array.isArray(list) && list.length > 0)
    );
}

export function isEmptyTeamBalances(value: TeamBalancesResponse): boolean {
    // Depending on the league the balances are in player_balances or in balancesheet.
    const data = (value.data ?? {}) as Record<string, unknown>;

    return ["player_balances", "balancesheet"].every((key) => {
        const list = data[key];

        return !Array.isArray(list) || list.length === 0;
    });
}

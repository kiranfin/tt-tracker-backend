import { RemixContextParseError, type JsonRecord } from "./remixContext.js";

function asRecord(value: unknown): JsonRecord | null {
    return typeof value === "object" && value !== null && !Array.isArray(value) ? (value as JsonRecord) : null;
}

/**
 * Loader data of the club page `mannschaften` in the shape of `/api/ttr/teams` ({ data: teams }). The rows under `teams_list.club_teams` have the same fields as the API, plus `team_nr` and `contest_type`.
 *
 * The loader also fetches match dates (`meetings_excerpt`) from the NU feed. If that fails, `data: null` comes with an error (PT500) although the teams themselves would be readable. That is then a read error.
 */
export function clubTeamsPageToApiResponse(routeData: JsonRecord): { data: unknown[]; error: null } {
    const data = asRecord(routeData.data);
    const teams = asRecord(data?.teams_list)?.club_teams;

    if (!Array.isArray(teams)) {
        throw new RemixContextParseError("Mannschaften loader data has no teams_list.club_teams.");
    }

    return { data: teams, error: null };
}

/**
 * Team lineup (`meldungendetails`) in the shape of `/api/ttr/team/players`: only the players of team `teamNumber`, sorted by rank, with the same field names as the API.
 *
 * `data.team` is null as long as the lineup for the half of the season is not released (e.g. second half in autumn). That returns an empty list, no error. If `data` is missing entirely, it is a read error.
 */
export function teamLineupToApiResponse(
    routeData: JsonRecord,
    teamNumber: number
): { data: JsonRecord[]; error: null } {
    const data = asRecord(routeData.data);

    if (!data) {
        throw new RemixContextParseError("Meldung loader data has no data.");
    }

    const rows = Array.isArray(data.team) ? data.team : [];

    const players = rows
        .map(asRecord)
        .filter((row): row is JsonRecord => row !== null && Number(row.team_number) === teamNumber)
        .map((row) => ({
            firstname: row.player_firstname ?? null,
            lastname: row.player_lastname ?? null,
            internal_id: row.player_id ?? null,
            rank: row.player_rank ?? null
        }))
        .sort((a, b) => Number(a.rank ?? Infinity) - Number(b.rank ?? Infinity));

    return { data: players, error: null };
}

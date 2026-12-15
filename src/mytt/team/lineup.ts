import { TeamPlayersResponseSchema } from "../../schemas.js";
import type { ClubTeamsResponse, TeamPlayersResponse } from "../../schemas.js";
import { teamLineupToApiResponse } from "../../sources/html/clubTeams.js";
import { getRouteDataFromPage } from "../../sources/html/pageRoute.js";
import { RemixContextParseError, type JsonRecord } from "../../sources/html/remixContext.js";
import { RelayRequiredError } from "../../upstream/errors.js";
import { parseUpstream } from "../../upstream/parse.js";
import { getCurrentSeasonSegment } from "../../utils/season.js";
import { buildClubLineupPath, CLUB_LINEUP_ROUTE_ID, getClubTeamsFromPage } from "../club.js";
import { buildTeamInfosPagePath, TEAM_INFOS_ROUTE_ID } from "./paths.js";

function readTeamClub(routeData: Record<string, unknown>) {
    const data = routeData.data as { club_id?: unknown; organisation_short?: unknown } | null | undefined;
    const clubNumber = typeof data?.club_id === "string" ? data.club_id.trim() : "";
    const organization = typeof data?.organisation_short === "string" ? data.organisation_short.trim() : "";

    if (!clubNumber || !organization) {
        throw new RemixContextParseError("Teaminfo loader data has no club_id or organisation_short.");
    }

    return { clubNumber, organization: organization.toUpperCase() };
}

type LineupHalf = "vr" | "rr";

// Half of the season for the lineup: from January the second half applies, before that the first.
function lineupHalves(now = new Date()): LineupHalf[] {
    return now.getMonth() < 6 ? ["rr", "vr"] : ["vr"];
}

/** A team lineup. It applies to all teams of a competition in the club. */
export type ClubLineupRef = {
    organization: string;
    clubNumber: string;
    season: string;
    contestType: string;
    half: LineupHalf;
};

/**
 * Store of the caller for intermediate results of the HTML fallback. Club list and lineup apply to all teams
 * of a club, without a store every team fetches both pages again.
 */
export type TeamPagesStore = {
    getClubTeams: (organization: string, clubNumber: string) => ClubTeamsResponse | undefined;
    putClubTeams: (organization: string, clubNumber: string, teams: ClubTeamsResponse) => void;
    getLineup: (ref: ClubLineupRef) => JsonRecord | undefined;
    putLineup: (ref: ClubLineupRef, routeData: JsonRecord) => void;
};

export const NO_STORE: TeamPagesStore = {
    getClubTeams: () => undefined,
    putClubTeams: () => {},
    getLineup: () => undefined,
    putLineup: () => {}
};

function isRejected<T>(entry: PromiseSettledResult<T>): entry is PromiseRejectedResult {
    return entry.status === "rejected";
}

/** Lineup from the store, otherwise from the page. Only what could be read is stored. */
async function loadLineup(ref: ClubLineupRef, teamNumber: number, store: TeamPagesStore) {
    const cached = store.getLineup(ref);

    if (cached) {
        return teamLineupToApiResponse(cached, teamNumber);
    }

    const { routeData } = await getRouteDataFromPage({
        path: buildClubLineupPath({
            association: ref.organization,
            season: ref.season,
            clubNumber: ref.clubNumber,
            contestType: ref.contestType,
            half: ref.half
        }),
        routeId: CLUB_LINEUP_ROUTE_ID
    });

    const lineup = teamLineupToApiResponse(routeData, teamNumber);

    store.putLineup(ref, routeData);

    return lineup;
}

/**
 * Lineup from the web pages when `/api/ttr/team/players` is down. The lineup belongs to the club, but the route only knows the team ID. Therefore:
 *
 * 1. Team info page (team ID only) for club and association
 * 2. Teams of the club (from the store, otherwise the club page) for number and competition of the team
 * 3. Lineup of the competition (from the store, otherwise the page), filtered to the team
 *
 * Step 2 deliberately does not use the API: it is down right now, and over the device relay every fetch that builds on another costs one round (the app does at most four). So it stays at four: API, team info, club page, lineup. In the second half of the season the first and second half load in parallel in the same round, because the second-half lineup is empty until it is released. That costs one more fetch only on this outage path. Club list and lineup land in the store, so further teams of the same club only need API and team info.
 */
export async function getTeamPlayersFromPages(teamId: string, store: TeamPagesStore): Promise<TeamPlayersResponse> {
    const { routeData: infos } = await getRouteDataFromPage({
        path: buildTeamInfosPagePath(teamId),
        routeId: TEAM_INFOS_ROUTE_ID
    });

    const club = readTeamClub(infos);

    // Number and competition are only in lists from the club page, not in those from the API.
    const findTeam = (teams: ClubTeamsResponse | undefined) => {
        const team = teams?.data.find((entry) => String(entry.team_id ?? "") === teamId);
        const teamNumber = Number(team?.team_nr);
        const contestType = team?.contest_type?.trim();

        return Number.isInteger(teamNumber) && contestType ? { teamNumber, contestType } : null;
    };

    const loadClubTeams = async () => {
        const teams = await getClubTeamsFromPage(club);

        store.putClubTeams(club.organization, club.clubNumber, teams);

        return teams;
    };

    // A stored list can be older (season change): if the team is missing in it, fetch the club page.
    const team =
        findTeam(store.getClubTeams(club.organization, club.clubNumber)) ?? findTeam(await loadClubTeams());

    if (!team) {
        throw new RemixContextParseError(`Team ${teamId} not found in the club's team list.`);
    }

    const { teamNumber, contestType } = team;
    const season = getCurrentSeasonSegment();

    // allSettled instead of all: with relay all misses must be reported before the answer goes to the app.
    const settled = await Promise.allSettled(
        lineupHalves().map((half) =>
            loadLineup({ ...club, season, contestType, half }, teamNumber, store)
        )
    );

    return parseUpstream(TeamPlayersResponseSchema, pickLineup(settled), "team_players:html");
}

/**
 * Picks the fitting one from the lineups of the halves (in the order of lineupHalves):
 *
 * - A relay miss goes first so the app fetches all missing pages in one round.
 * - Otherwise the first half with players. If the second half fails but the first half has players, its lineup is better than an error.
 * - None with players and one failed: its error, because the empty list could be wrong.
 * - All empty (lineup not released yet): the empty list.
 */
export function pickLineup<T extends { data: unknown[] }>(settled: PromiseSettledResult<T>[]): T {
    const relayMiss = settled.find(
        (entry): entry is PromiseRejectedResult => isRejected(entry) && entry.reason instanceof RelayRequiredError
    );

    if (relayMiss) {
        throw relayMiss.reason;
    }

    const lineups = settled.flatMap((entry) => (entry.status === "fulfilled" ? [entry.value] : []));
    const filled = lineups.find((entry) => entry.data.length > 0);
    const failed = settled.find(isRejected);

    if (filled) {
        return filled;
    }

    if (failed || lineups.length === 0) {
        throw failed?.reason ?? new RemixContextParseError("No lineup half was loaded.");
    }

    return lineups[lineups.length - 1];
}

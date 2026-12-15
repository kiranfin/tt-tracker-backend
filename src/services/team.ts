import { cacheKeys } from "../cacheKeys.js";
import {
    getTeamBalances,
    getTeamInfos,
    getTeamPlayers,
    getTeamSchedule,
    getTeamSimpleSchedule,
    type TeamPagesStore
} from "../mytt/team.js";
import { peekCached, peekUsableCached, putCached } from "../cache/index.js";
import { DATA_POLICIES, getFreshMs } from "../policies.js";
import type { ClubTeamsResponse, TeamScheduleResponse } from "../schemas.js";
import type { JsonRecord } from "../sources/html/remixContext.js";
import { teamScheduleDates } from "../sources/scheduleDates.js";
import { matchWindowFromCachedSchedule, readByPolicy } from "./read.js";

export type TeamRef = {
    association: string;
    season: string;
    groupId: string;
    leagueSlug: string;
    teamId: string;
    teamNameSlug: string;
};

type RoundFilter = "gesamt" | "vr" | "rr";

/**
 * Store for the HTML fallback of the team players in the normal cache. The club list lives under the same key
 * as that of the club route: the list from the club page has the same rows as the API one, plus number and
 * competition. It is also read when expired (team IDs do not change within a season, if one is missing the
 * fallback fetches the page again). The lineup only counts while fresh, it changes with late registrations.
 */
const teamPagesStore: TeamPagesStore = {
    getClubTeams: (organization, clubNumber) =>
        peekUsableCached<ClubTeamsResponse>(cacheKeys.clubTeams(organization, clubNumber)),
    putClubTeams: (organization, clubNumber, teams) =>
        putCached(
            cacheKeys.clubTeams(organization, clubNumber),
            teams,
            getFreshMs("CLUB_TEAMS", teams),
            DATA_POLICIES.CLUB_TEAMS.staleMax,
            "html"
        ),
    getLineup: (ref) => peekCached<JsonRecord>(cacheKeys.clubLineup(ref)),
    putLineup: (ref, routeData) =>
        putCached(
            cacheKeys.clubLineup(ref),
            routeData,
            getFreshMs("CLUB_LINEUP", routeData),
            DATA_POLICIES.CLUB_LINEUP.staleMax,
            "html"
        )
};

export function getTeamPlayerList(teamId: string) {
    return readByPolicy({
        kind: "TEAM_PLAYERS",
        key: cacheKeys.teamPlayers(teamId),
        load: () => getTeamPlayers({ teamId }, teamPagesStore)
    });
}

export function getTeamSimpleScheduleData(teamId: string, season: string) {
    return readByPolicy({
        kind: "TEAM_SIMPLE_SCHEDULE",
        key: cacheKeys.teamSimpleSchedule(teamId, season),
        load: () => getTeamSimpleSchedule({ teamId, season })
    });
}

export function getTeamInfoData(team: TeamRef) {
    return readByPolicy({
        kind: "TEAM_INFOS",
        key: cacheKeys.teamInfos(team),
        load: () => getTeamInfos(team)
    });
}

export function getTeamScheduleData(team: TeamRef, filter: RoundFilter) {
    return readByPolicy({
        kind: "TEAM_SCHEDULE",
        key: cacheKeys.teamSchedule(team, filter),
        load: () => getTeamSchedule({ ...team, filter })
    });
}

export function getTeamBalanceData(team: TeamRef, filter: RoundFilter) {
    return readByPolicy({
        kind: "TEAM_BALANCES",
        key: cacheKeys.teamBalances(team, filter),
        load: () => getTeamBalances({ ...team, filter }),
        // Balances only change after matches: the window comes from the team schedule.
        freshContext: () => ({
            matchWindow: matchWindowFromCachedSchedule<TeamScheduleResponse>(
                cacheKeys.teamSchedule(team, filter),
                teamScheduleDates
            )
        })
    });
}

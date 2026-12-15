import { TeamBalancesResponseSchema, TeamInfoResponseSchema, TeamPlayersResponseSchema, TeamScheduleResponseSchema, TeamSimpleScheduleResponseSchema } from "../../schemas.js";
import type { TeamBalancesResponse, TeamInfoResponse, TeamPlayersResponse, TeamScheduleResponse, TeamSimpleScheduleResponse } from "../../schemas.js";
import { fetchWithFallback } from "../../sources/fetchWithFallback.js";
import { validateTeamSchedule } from "../../sources/validate.js";
import { getJsonFromMytt, getRouteDataWithHtmlFallback } from "../request.js";
import { type TeamPagesStore, getTeamPlayersFromPages, NO_STORE } from "./lineup.js";
import { TEAM_INFOS_ROUTE_ID, buildTeamContextPath, type TeamRoundFilter, TEAM_SCHEDULE_ROUTE_ID, TEAM_BALANCES_ROUTE_ID } from "./paths.js";

export async function getTeamPlayers(
    params: { teamId: string },
    // Store for club list and lineup (cache of the caller), saves fetches in the fallback.
    store: Partial<TeamPagesStore> = {}
): Promise<TeamPlayersResponse> {
    const searchParams = new URLSearchParams({
        teamId: params.teamId
    });

    return fetchWithFallback({
        name: "team_players",
        primary: () =>
            getJsonFromMytt({
                name: "team_players",
                path: "/api/ttr/team/players",
                searchParams,
                schema: TeamPlayersResponseSchema
            }),
        fallback: () => getTeamPlayersFromPages(params.teamId, { ...NO_STORE, ...store })
    });
}

export async function getTeamSimpleSchedule(params: {
    teamId: string;
    season: string;
}): Promise<TeamSimpleScheduleResponse> {
    const searchParams = new URLSearchParams({
        teamId: params.teamId,
        season: params.season
    });

    return getJsonFromMytt({
        path: "/api/ttr/team/schedule",
        searchParams,
        schema: TeamSimpleScheduleResponseSchema
    });
}

export async function getTeamInfos(params: {
    association: string;
    season: string;
    groupId: string;
    leagueSlug?: string;
    teamId: string;
    teamNameSlug?: string;
}): Promise<TeamInfoResponse> {
    const searchParams = new URLSearchParams({ _data: TEAM_INFOS_ROUTE_ID });

    return getRouteDataWithHtmlFallback({
        name: "team_infos",
        path: buildTeamContextPath({
            ...params,
            page: "infos"
        }),
        searchParams,
        schema: TeamInfoResponseSchema
    });
}

export async function getTeamSchedule(params: {
    association: string;
    season: string;
    groupId: string;
    leagueSlug?: string;
    teamId: string;
    teamNameSlug?: string;
    filter?: TeamRoundFilter;
}): Promise<TeamScheduleResponse> {
    const filter = params.filter ?? "gesamt";

    const searchParams = new URLSearchParams({ _data: TEAM_SCHEDULE_ROUTE_ID });

    return getRouteDataWithHtmlFallback({
        name: "team_schedule",
        path: buildTeamContextPath({
            ...params,
            page: "spielplan",
            filter
        }),
        searchParams,
        schema: TeamScheduleResponseSchema,
        validate: validateTeamSchedule
    });
}

export async function getTeamBalances(params: {
    association: string;
    season: string;
    groupId: string;
    leagueSlug?: string;
    teamId: string;
    teamNameSlug?: string;
    filter?: TeamRoundFilter;
}): Promise<TeamBalancesResponse> {
    const filter = params.filter ?? "gesamt";

    const searchParams = new URLSearchParams({ _data: TEAM_BALANCES_ROUTE_ID });

    return getRouteDataWithHtmlFallback({
        name: "team_balances",
        path: buildTeamContextPath({
            ...params,
            page: "spielerbilanzen",
            filter
        }),
        searchParams,
        schema: TeamBalancesResponseSchema
    });
}

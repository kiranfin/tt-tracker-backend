import { ClubScheduleResponseSchema, ClubTeamsResponseSchema } from "../../schemas.js";
import type { ClubScheduleResponse, ClubTeamsResponse } from "../../schemas.js";
import { fetchWithFallback } from "../../sources/fetchWithFallback.js";
import { clubTeamsPageToApiResponse } from "../../sources/html/clubTeams.js";
import { getRouteDataFromPage } from "../../sources/html/pageRoute.js";
import { validateClubSchedule } from "../../sources/validate.js";
import { parseUpstream } from "../../upstream/parse.js";
import { getCurrentSeasonSegment } from "../../utils/season.js";
import { getJsonFromMytt, getRouteDataWithHtmlFallback } from "../request.js";
import { buildClubContextPath, CLUB_TEAMS_ROUTE_ID, CLUB_SCHEDULE_ROUTE_ID } from "./paths.js";

/**
 * Teams of the club from the club page. The list is always the current one, whatever season is in the path,
 * hence the current season.
 */
export async function getClubTeamsFromPage(params: {
    clubNumber: string;
    organization: string;
}): Promise<ClubTeamsResponse> {
    const { routeData } = await getRouteDataFromPage({
        path: buildClubContextPath({
            association: params.organization,
            season: getCurrentSeasonSegment(),
            clubNumber: params.clubNumber,
            page: "mannschaften"
        }),
        routeId: CLUB_TEAMS_ROUTE_ID
    });

    return parseUpstream(ClubTeamsResponseSchema, clubTeamsPageToApiResponse(routeData), "club_teams:html");
}

/** Teams of the club: JSON API first, on an API outage the club page `mannschaften`. */
export async function getClubTeams(params: {
    clubNumber: string;
    organization: string;
}): Promise<ClubTeamsResponse> {
    const searchParams = new URLSearchParams({
        clubNumber: params.clubNumber,
        organization: params.organization
    });

    return fetchWithFallback({
        name: "club_teams",
        primary: () =>
            getJsonFromMytt({
                name: "club_teams",
                path: "/api/ttr/teams",
                searchParams,
                schema: ClubTeamsResponseSchema
            }),
        fallback: () => getClubTeamsFromPage(params)
    });
}

export async function getClubSchedule(params: {
    organization: string;
    clubNumber: string;
    season: string;
    clubSlug?: string;
    dateStart?: string;
    dateEnd?: string;
}): Promise<ClubScheduleResponse> {
    const searchParams = new URLSearchParams({ _data: CLUB_SCHEDULE_ROUTE_ID });

    if (params.dateStart) {
        searchParams.set("date_start", params.dateStart);
    }

    if (params.dateEnd) {
        searchParams.set("date_end", params.dateEnd);
    }

    return getRouteDataWithHtmlFallback({
        name: "club_schedule",
        path: buildClubContextPath({
            association: params.organization,
            season: params.season,
            clubNumber: params.clubNumber,
            clubSlug: params.clubSlug,
            page: "spielplan"
        }),
        searchParams,
        schema: ClubScheduleResponseSchema,
        validate: validateClubSchedule
    });
}

import { toLeagueSlug } from "../league.js";

export type TeamRoundFilter = "gesamt" | "vr" | "rr";

const TEAM_ROUTE_PREFIX =
    "routes/click-tt+/$association+/$season+/$type+/($groupname).gruppe.$urlid_.mannschaft.$teamid.$teamname+";

export const TEAM_INFOS_ROUTE_ID = `${TEAM_ROUTE_PREFIX}/infos`;

export const TEAM_SCHEDULE_ROUTE_ID = `${TEAM_ROUTE_PREFIX}/spielplan.$filter`;

export const TEAM_BALANCES_ROUTE_ID = `${TEAM_ROUTE_PREFIX}/spielerbilanzen.$filter`;

export function buildTeamContextPath(params: {
    association: string;
    season: string;
    groupId: string;
    leagueSlug?: string;
    teamId: string;
    teamNameSlug?: string;
    page: "infos" | "spielplan" | "spielerbilanzen";
    filter?: TeamRoundFilter;
}) {
    const leagueSlug = toLeagueSlug(params.leagueSlug);
    const teamNameSlug = params.teamNameSlug?.trim() || "x";

    const segments = [
        "click-tt",
        params.association,
        params.season,
        "ligen",
        leagueSlug,
        "gruppe",
        params.groupId,
        "mannschaft",
        params.teamId,
        teamNameSlug,
        params.page
    ];

    if (params.filter) {
        segments.push(params.filter);
    }

    return `/${segments.map((segment) => encodeURIComponent(segment)).join("/")}`;
}

/**
 * Team info page from the team ID only. As with the match report the loader ignores association, season,
 * league, group and names (checked with placeholders only), yet it returns club and association of the team.
 */
export function buildTeamInfosPagePath(teamId: string): string {
    return `/click-tt/x/x/ligen/x/gruppe/x/mannschaft/${encodeURIComponent(teamId)}/x/infos`;
}

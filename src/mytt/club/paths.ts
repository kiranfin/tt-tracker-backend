const CLUB_ROUTE_PREFIX = "routes/click-tt+/$association+/$season+/verein.$clubid.$clubname+";

export const CLUB_SCHEDULE_ROUTE_ID = `${CLUB_ROUTE_PREFIX}/spielplan`;

export const CLUB_LAYOUT_ROUTE_ID = `${CLUB_ROUTE_PREFIX}/_layout`;

export const CLUB_INFO_ROUTE_ID = `${CLUB_ROUTE_PREFIX}/info`;

export const CLUB_TEAMS_ROUTE_ID = `${CLUB_ROUTE_PREFIX}/mannschaften`;

export const CLUB_LINEUP_ROUTE_ID = `${CLUB_ROUTE_PREFIX}/meldungendetails.$team_short.$filter`;

export function buildClubContextPath(params: {
    association: string;
    season: string;
    clubNumber: string;
    clubSlug?: string;
    page: "spielplan" | "info" | "mannschaften";
}) {
    const clubSlug = params.clubSlug?.trim() || "x";

    const segments = [
        "click-tt",
        params.association,
        params.season,
        "verein",
        params.clubNumber,
        clubSlug,
        params.page
    ];

    return `/${segments.map((segment) => encodeURIComponent(segment)).join("/")}`;
}

/** Team lineup of a competition ("Erwachsene", "J 19") for the first or second half of the season. */
export function buildClubLineupPath(params: {
    association: string;
    season: string;
    clubNumber: string;
    contestType: string;
    half: "vr" | "rr";
}) {
    const segments = [
        "click-tt",
        params.association,
        params.season,
        "verein",
        params.clubNumber,
        "x",
        "meldungendetails",
        params.contestType,
        params.half
    ];

    return `/${segments.map((segment) => encodeURIComponent(segment)).join("/")}`;
}

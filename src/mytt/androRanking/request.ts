import { getRouteDataWithHtmlFallback } from "../request.js";
import { getAndroAssociationPattern } from "./clubNr.js";

export const ANDRO_RANKING_PATH = "/rankings/andro-rangliste";

// The page only returns JSON with this user agent.
export const ANDRO_RANKING_HEADERS = { "user-agent": "curl/8.4.0" };

export function buildAndroRankingSearchParams(params: {
    organization: string;
    androClubNr: string;
}) {
    return new URLSearchParams({
        clubnr: params.androClubNr,
        fednickname: params.organization,
        continent: "all",
        country: "all",
        gender: "all",
        as: getAndroAssociationPattern(params.organization),
        "birth-range": "1926;2021",
        "ttr-range": "100;3000",
        "results-per-page": "100",
        page: "1",
        "current-ranking": "yes",
        "all-players": "on",
        _data: "routes/$"
    });
}

export async function fetchAndroRankingRaw(params: {
    organization: string;
    androClubNr: string;
}) {
    const searchParams = buildAndroRankingSearchParams({
        organization: params.organization,
        androClubNr: params.androClubNr
    });

    const sourcePath = `${ANDRO_RANKING_PATH}?${searchParams.toString()}`;

    const raw = await getRouteDataWithHtmlFallback({
        name: "andro_ranking",
        path: ANDRO_RANKING_PATH,
        searchParams,
        schema: {
            parse: (value) => value
        },
        extraHeaders: ANDRO_RANKING_HEADERS
    });

    return {
        raw,
        sourcePath
    };
}

// ---------------------------------------------------------------------------------------------
// Gesamte Rangliste (ohne Vereinsfilter)
// ---------------------------------------------------------------------------------------------

export type AndroGender = "all" | "male" | "female";

/** Ranking filter. Values are already validated (see services/androRanking.ts). */
export type AndroRankingFilter = {
    // DE: Deutsche und gleichgestellte (deutsche Rangliste), all: weltweit.
    country: "all" | "DE";
    gender: AndroGender;
    // Verbands Pattern (z.B. "DE.SW.R5.20") oder "all".
    association: string;
    birthFrom: number;
    birthTo: number;
    ttrFrom: number;
    ttrTo: number;
    // true: aktueller Q-TTR, false: Stand des letzten Stichtags.
    currentRanking: boolean;
};

/** Rows per fetch, the page allows no more. */
export const ANDRO_CHUNK_SIZE = 100;

// The page knows "m" and "w", other values (e.g. "male") are silently read as "all".
const ANDRO_GENDER_PARAMS: Record<AndroGender, string> = {
    all: "all",
    male: "m",
    female: "w"
};

export function buildAndroRankingFilterParams(filter: AndroRankingFilter, chunk: number) {
    const params = new URLSearchParams({
        continent: "all",
        // Without a login only "Deutschland" together with germans-ranking filters for the German ranking
        // (ranks "germanRank"). The page does not know "DE".
        country: filter.country === "DE" ? "Deutschland" : "all",
        gender: ANDRO_GENDER_PARAMS[filter.gender],
        as: filter.association,
        "birth-range": `${filter.birthFrom};${filter.birthTo}`,
        "ttr-range": `${filter.ttrFrom};${filter.ttrTo}`,
        "results-per-page": String(ANDRO_CHUNK_SIZE),
        page: String(chunk),
        "current-ranking": filter.currentRanking ? "yes" : "no",
        // Without this switch the page returns no rows without a login.
        "all-players": "on",
        _data: "routes/$"
    });

    if (filter.country === "DE") {
        params.set("germans-ranking", "on");
    }

    return params;
}

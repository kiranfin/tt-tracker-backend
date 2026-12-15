import { fetchHtmlPage } from "../../sources/html/fetchPage.js";
import { getJsonFromMytt } from "../request.js";
import { type LeagueHierarchyUpstream } from "./associations.js";

export function toPath(pathSegments: string[]) {
    return `/${pathSegments.map((segment) => encodeURIComponent(segment)).join("/")}`;
}

function toSearchParams(query?: Record<string, string | undefined>) {
    const searchParams = new URLSearchParams();

    for (const [key, value] of Object.entries(query ?? {})) {
        if (value !== undefined && value !== "") {
            searchParams.set(key, value);
        }
    }

    return searchParams;
}

export function fetchMyttPage(pathSegments: string[]) {
    return fetchHtmlPage({ path: toPath(pathSegments) });
}

function fetchMyttJson<T>(pathSegments: string[], query: Record<string, string | undefined>) {
    return getJsonFromMytt({
        name: "league_hierarchy",
        path: toPath(pathSegments),
        searchParams: toSearchParams(query),
        schema: { parse: (value) => value as T }
    });
}

export function fetchLeagueHierarchy(
    association: string,
    season: string,
    competitionType: "ligen" | "pokalspiele",
    championship: string
) {
    return fetchMyttJson<LeagueHierarchyUpstream>(
        ["click-tt", association, season, competitionType, championship],
        {
            _data: "routes/click-tt+/$association+/$season+/$type+/$championship"
        }
    );
}

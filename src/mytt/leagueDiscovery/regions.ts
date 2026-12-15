import { fetchHtmlPageWithUrl } from "../../sources/html/fetchPage.js";
import { type RegionReference, type LeagueHierarchyUpstream } from "./associations.js";
import { decodeHtmlEntities, stripHtml, safeDecodeURIComponent } from "./html.js";
import { toPath, fetchLeagueHierarchy } from "./fetching.js";

export function extractRegionLinks(
    html: string,
    association: string,
    season: string
): RegionReference[] {
    const result: RegionReference[] = [];
    const seen = new Set<string>();
    const marker = `/click-tt/${association}/${season}/ligen/`;
    const linkRegex = /<a\b[^>]*href=["']([^"']+)["'][^>]*>([\s\S]*?)<\/a>/gi;

    let match: RegExpExecArray | null;

    while ((match = linkRegex.exec(html)) !== null) {
        const href = decodeHtmlEntities(match[1] ?? "");
        const label = stripHtml(match[2] ?? "");

        if (!label || label.toLowerCase().startsWith("image:")) {
            continue;
        }

        const markerIndex = href.indexOf(marker);

        if (markerIndex === -1) {
            continue;
        }

        const parts = href
            .slice(markerIndex + marker.length)
            .split(/[?#]/)[0]
            .split("/");

        // Links to single groups (".../ligen/Landesliga_Gr._1/gruppe/520588/...") are not a level, the first
        // segment there is the league slug.
        if (parts[1] === "gruppe") {
            continue;
        }

        const championshipSlug = safeDecodeURIComponent(parts[0] ?? "");

        if (!championshipSlug || seen.has(championshipSlug)) {
            continue;
        }

        seen.add(championshipSlug);

        const type =
            label.toLowerCase().includes("verbandsspielklasse") ||
            championshipSlug === `SK_${association}_${season}`
                ? "association"
                : "region";

        result.push({
            id: `${association}:${season}:${championshipSlug}`,
            name: label,
            association,
            season,
            championshipSlug,
            type
        });
    }

    return result;
}

// "SK Bez. HN 26/27" -> "SK_Bez._HN_26--27", so baut myTischtennis die Pfade.
export function toChampionshipSlug(nickname: string): string {
    return nickname
        .trim()
        .replace(/\//g, "--")
        .replace(/\s+/g, "_");
}

// Slug from ".../click-tt/TTBW/26--27/ligen/SK_TTBW_26--27", otherwise null.
export function championshipSlugFromUrl(
    url: string,
    association: string,
    season: string
): string | null {
    let pathname: string;

    try {
        pathname = new URL(url).pathname;
    } catch {
        return null;
    }

    const marker = `/click-tt/${association}/${season}/ligen/`.toLowerCase();
    const markerIndex = pathname.toLowerCase().indexOf(marker);

    if (markerIndex === -1) {
        return null;
    }

    const slug = pathname.slice(markerIndex + marker.length).split("/")[0] ?? "";

    return safeDecodeURIComponent(slug) || null;
}

function withoutSeasonSuffix(name: string): string {
    return name.replace(/\s+\d{2}(\d{2})?\/\d{2}$/, "").trim();
}

/**
 * Regions from the hierarchy of a level: the level itself plus its direct sublevels in the same association.
 * Sublevels of other associations (for the DTTB all state associations) have their own paths and show up as
 * their own association.
 */
export function regionsFromHierarchy(
    raw: LeagueHierarchyUpstream,
    association: string,
    season: string,
    rootSlug: string
): RegionReference[] {
    const result: RegionReference[] = [
        {
            id: `${association}:${season}:${rootSlug}`,
            name: "Verbandsspielklassen",
            association,
            season,
            championshipSlug: rootSlug,
            type: "association"
        }
    ];

    const seen = new Set([rootSlug]);

    for (const league of raw.lowerLeagues ?? []) {
        const nickname = league.championshipNickname?.trim() ?? "";
        const federation = league.federationNickname?.trim().toLowerCase() ?? "";

        if (!nickname || federation !== association.toLowerCase()) {
            continue;
        }

        const championshipSlug = toChampionshipSlug(nickname);

        if (seen.has(championshipSlug)) {
            continue;
        }

        seen.add(championshipSlug);

        result.push({
            id: `${association}:${season}:${championshipSlug}`,
            name:
                withoutSeasonSuffix(league.championshipName?.trim() ?? "") ||
                league.regionName?.trim() ||
                nickname,
            association,
            season,
            championshipSlug,
            type: "region"
        });
    }

    return result;
}

export async function loadLeagueRegions(
    association: string,
    season: string
): Promise<{
    association: string;
    season: string;
    regions: RegionReference[];
}> {
    const { html, finalUrl } = await fetchHtmlPageWithUrl({
        path: toPath(["click-tt", association, season, "ligen"])
    });

    let regions = extractRegionLinks(html, association, season);

    // Some associations (e.g. TTBW, HaTTV, STTB, DTTB) redirect the overview straight to their association
    // level. There only group links exist, the sublevels exist only in the JSON.
    const rootSlug =
        regions.length === 0 ? championshipSlugFromUrl(finalUrl, association, season) : null;

    if (rootSlug) {
        const raw = await fetchLeagueHierarchy(association, season, "ligen", rootSlug);

        regions = regionsFromHierarchy(raw, association, season, rootSlug);
    }

    return {
        association,
        season,
        regions
    };
}

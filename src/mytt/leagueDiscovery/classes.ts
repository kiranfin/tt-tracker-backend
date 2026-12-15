import { fetchWithFallback } from "../../sources/fetchWithFallback.js";
import { UpstreamFormatError } from "../../upstream/errors.js";
import { type LeagueHierarchyUpstream, type LeagueClassReference } from "./associations.js";
import { toClickTtLeagueSlug, decodeHtmlEntities, stripHtml, safeDecodeURIComponent } from "./html.js";
import { fetchLeagueHierarchy, fetchMyttPage } from "./fetching.js";

function normalizeLeagueHierarchy(
    raw: LeagueHierarchyUpstream,
    association: string,
    season: string,
    championship: string,
    competitionType: "ligen" | "pokalspiele"
): {
    sections: Array<{
        contest: string | null;
        groups: LeagueClassReference[];
    }>;
    classes: LeagueClassReference[];
    raw: LeagueHierarchyUpstream;
    strategy: "json";
} {
    const sections = (raw.data ?? []).map((section) => {
        const contest = section.contest?.trim() || null;

        const groups = (section.groups ?? [])
            .map((group): LeagueClassReference | null => {
                const name = group.name?.trim() || "Unbekannte Spielklasse";
                const groupId = String(
                    group.group_urlid ?? group.groupId ?? group.urlid ?? ""
                ).trim();

                if (!groupId) {
                    return null;
                }

                const leagueId = String(group.league_id ?? "").trim();
                const leagueSlug =
                    group.league_slug?.trim() ||
                    group.leagueSlug?.trim() ||
                    toClickTtLeagueSlug(name);

                return {
                    id: `${association}:${season}:${groupId}`,
                    name,
                    contest,
                    association,
                    season,
                    championship,
                    competitionType,
                    leagueId,
                    groupId,
                    groupUrlId: groupId,
                    leagueSlug
                };
            })
            .filter((item): item is LeagueClassReference => item !== null);

        return {
            contest,
            groups
        };
    });

    return {
        sections,
        classes: sections.flatMap((section) => section.groups),
        raw,
        strategy: "json"
    };
}

function extractLeagueClassLinks(
    html: string,
    association: string,
    season: string,
    championship: string,
    competitionType: "ligen" | "pokalspiele"
): LeagueClassReference[] {
    const result: LeagueClassReference[] = [];
    const seen = new Set<string>();
    const marker = `/click-tt/${association}/${season}/${competitionType}/`;
    const linkRegex = /<a\b[^>]*href=["']([^"']+)["'][^>]*>([\s\S]*?)<\/a>/gi;

    let match: RegExpExecArray | null;

    while ((match = linkRegex.exec(html)) !== null) {
        const href = decodeHtmlEntities(match[1] ?? "");
        const name = stripHtml(match[2] ?? "");

        if (!name || name.toLowerCase().startsWith("image:")) {
            continue;
        }

        const markerIndex = href.indexOf(marker);

        if (markerIndex === -1) {
            continue;
        }

        const rest = href
            .slice(markerIndex + marker.length)
            .split(/[?#]/)[0];

        const parts = rest.split("/");

        const leagueSlug = safeDecodeURIComponent(parts[0] ?? "");
        const groupKeyword = parts[1];
        const groupId = safeDecodeURIComponent(parts[2] ?? "");

        if (groupKeyword !== "gruppe" || !leagueSlug || !groupId) {
            continue;
        }

        if (seen.has(groupId)) {
            continue;
        }

        seen.add(groupId);

        result.push({
            id: `${association}:${season}:${groupId}`,
            name,
            contest: null,
            association,
            season,
            championship,
            competitionType,
            leagueId: "",
            groupId,
            groupUrlId: groupId,
            leagueSlug
        });
    }

    return result;
}

type LoadedLeagueClasses = {
    sections: Array<{
        contest: string | null;
        groups: LeagueClassReference[];
    }>;
    classes: LeagueClassReference[];
    raw: LeagueHierarchyUpstream | null;
    strategy: "json" | "html";
};

export async function loadLeagueClasses(params: {
    association: string;
    season: string;
    championship: string;
    competitionType: "ligen" | "pokalspiele";
}): Promise<LoadedLeagueClasses> {
    const { association, season, championship, competitionType } = params;

    return fetchWithFallback<LoadedLeagueClasses>({
        name: "league_hierarchy",
        // The page has its own parser (links), independent of the JSON format.
        fallbackOnFormatError: true,
        primary: async () => {
            const raw = await fetchLeagueHierarchy(
                association,
                season,
                competitionType,
                championship
            );

            let normalized: ReturnType<typeof normalizeLeagueHierarchy>;

            try {
                normalized = normalizeLeagueHierarchy(
                    raw,
                    association,
                    season,
                    championship,
                    competitionType
                );
            } catch (error) {
                throw new UpstreamFormatError("league_hierarchy", [
                    error instanceof Error ? error.message : "unreadable hierarchy"
                ]);
            }

            if (normalized.classes.length === 0) {
                throw new UpstreamFormatError("league_hierarchy", ["no classes"]);
            }

            return normalized;
        },
        fallback: async () => {
            const html = await fetchMyttPage([
                "click-tt",
                association,
                season,
                competitionType,
                championship
            ]);

            const classes = extractLeagueClassLinks(
                html,
                association,
                season,
                championship,
                competitionType
            );

            return {
                sections: [
                    {
                        contest: null,
                        groups: classes
                    }
                ],
                classes,
                raw: null,
                strategy: "html" as const
            };
        }
    });
}

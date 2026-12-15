import { searchClubs } from "../search.js";

const ANDRO_CLUB_NR_OVERRIDES: Record<string, string> = {
    // Manual emergency overrides stay possible.
    // Format: "ASSOCIATION:clickTTClubId": "classic Andro club number"
    // TTV Pleidelsheim
    "TTBW:2055064": "08065"
};

const ANDRO_ASSOCIATION_PATTERNS: Record<string, string> = {
    TTBW: "DE.SW.R5.20"
};

export type AndroClubNrResolutionSource =
    | "explicit"
    | "cache"
    | "manual_override"
    | "direct"
    | "dynamic_search"
    | "unresolved";

type AndroClubNrResolution = {
    clubNr: string;
    source: AndroClubNrResolutionSource;
};

/**
 * Small lookup for the resolved Andro club number (click-TT number to Andro number). The source layer has no
 * cache, so the service passes a store in.
 */
export type ResolvedAndroClubNrStore = {
    get: (organization: string, clubNumber: string) => string | undefined;
    set: (organization: string, clubNumber: string, androClubNr: string) => void;
};

export function getAndroAssociationPattern(organization: string) {
    return ANDRO_ASSOCIATION_PATTERNS[organization.toUpperCase()] ?? "all";
}

function normalizeClubNameForCompare(value: string) {
    return value
        .trim()
        .toLowerCase()
        .replaceAll("ä", "ae")
        .replaceAll("ö", "oe")
        .replaceAll("ü", "ue")
        .replaceAll("ß", "ss")
        .replace(/[^a-z0-9]+/g, " ")
        .replace(/\s+/g, " ")
        .trim();
}

function scoreClubNameMatch(queryNormalized: string, candidateName: string) {
    const candidateNormalized = normalizeClubNameForCompare(candidateName);

    if (!queryNormalized || !candidateNormalized) {
        return 0;
    }

    if (candidateNormalized === queryNormalized) {
        return 100;
    }

    if (candidateNormalized.includes(queryNormalized)) {
        return 80;
    }

    if (queryNormalized.includes(candidateNormalized)) {
        return 70;
    }

    const queryParts = new Set(queryNormalized.split(" "));
    const candidateParts = new Set(candidateNormalized.split(" "));

    let overlap = 0;

    for (const part of queryParts) {
        if (candidateParts.has(part)) {
            overlap += 1;
        }
    }

    return overlap;
}

export async function findAndroClubNrCandidates(params: {
    organization: string;
    clubName?: string;
}) {
    const clubName = params.clubName?.trim();

    if (!clubName) {
        return [];
    }

    const searchResult = await searchClubs({
        query: clubName,
        page: 1,
        pagesize: 10
    });

    const normalizedQuery = normalizeClubNameForCompare(clubName);

    return searchResult.results
        .filter((club) => {
            const org = String(club.organization_short ?? "").toUpperCase();
            return org === params.organization.toUpperCase();
        })
        .map((club) => ({
            clubNr: String(club.clubnr ?? "").trim(),
            clubName: String(club.clubname ?? "").trim(),
            score: scoreClubNameMatch(
                normalizedQuery,
                String(club.clubname ?? "")
            )
        }))
        .filter((candidate) => candidate.clubNr.length > 0)
        .sort((left, right) => right.score - left.score)
        .slice(0, 5);
}

export function getInitialAndroClubNrResolution(params: {
    organization: string;
    clubNumber: string;
    androClubNr?: string;
    resolved?: ResolvedAndroClubNrStore;
}): AndroClubNrResolution {
    const organization = params.organization.toUpperCase();
    const cacheKey = `${organization}:${params.clubNumber}`;

    if (params.androClubNr?.trim()) {
        return {
            clubNr: params.androClubNr.trim(),
            source: "explicit"
        };
    }

    const cached = params.resolved?.get(organization, params.clubNumber);

    if (cached) {
        return {
            clubNr: cached,
            source: "cache"
        };
    }

    const manualOverride = ANDRO_CLUB_NR_OVERRIDES[cacheKey];

    if (manualOverride) {
        return {
            clubNr: manualOverride,
            source: "manual_override"
        };
    }

    return {
        clubNr: params.clubNumber,
        source: "direct"
    };
}

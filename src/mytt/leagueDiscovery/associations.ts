export const DEFAULT_SEASON = "25--26";

export type AssociationReference = {
    id: string;
    association: string;
    shortName: string;
    name: string;
    androPattern: string | null;
};

export type RegionReference = {
    id: string;
    name: string;
    association: string;
    season: string;
    championshipSlug: string;
    type: "association" | "region";
};

export type LeagueClassReference = {
    id: string;
    name: string;
    contest: string | null;
    association: string;
    season: string;
    championship: string;
    competitionType: "ligen" | "pokalspiele";
    leagueId: string;
    groupId: string;
    groupUrlId: string;
    leagueSlug: string;
};

export type LeagueHierarchyUpstream = {
    data?: Array<{
        contest?: string | null;
        groups?: Array<{
            name?: string | null;
            league_id?: string | number | null;
            group_urlid?: string | number | null;
            groupId?: string | number | null;
            urlid?: string | number | null;
            league_slug?: string | null;
            leagueSlug?: string | null;
        }>;
    }>;
    higherLeagues?: unknown[];
    lowerLeagues?: Array<{
        type?: string | null;
        regionName?: string | null;
        championshipName?: string | null;
        championshipNickname?: string | null;
        federationNickname?: string | null;
    }>;
    championship?: string;
    association?: string;
    season?: string;
    seasonType?: string;
    error?: unknown;
};

export const ASSOCIATIONS: AssociationReference[] = [
    {
        id: "DTTB",
        association: "DTTB",
        shortName: "DTTB",
        name: "Deutscher Tischtennis Bund",
        androPattern: null
    },
    {
        id: "BaTTV",
        association: "BaTTV",
        shortName: "BaTTV",
        name: "Baden",
        androPattern: "DE.SW.R5.01"
    },
    {
        id: "TTBW",
        association: "TTBW",
        shortName: "TTBW",
        name: "Baden-Württemberg",
        androPattern: "DE.SW.R5.20"
    },
    {
        id: "ByTTV",
        association: "ByTTV",
        shortName: "ByTTV",
        name: "Bayern",
        androPattern: "DE.SU.R1.02"
    },
    {
        id: "BTTV",
        association: "BTTV",
        shortName: "BTTV",
        name: "Berlin",
        androPattern: "DE.NO.R6.03"
    },
    {
        id: "TTVB",
        association: "TTVB",
        shortName: "TTVB",
        name: "Brandenburg",
        androPattern: "DE.NO.R6.04"
    },
    {
        id: "FTTB",
        association: "FTTB",
        shortName: "FTTB",
        name: "Bremen",
        androPattern: "DE.NO.R6.05"
    },
    {
        id: "HaTTV",
        association: "HaTTV",
        shortName: "HaTTV",
        name: "Hamburg",
        androPattern: "DE.NO.R6.06"
    },
    {
        id: "HeTTV",
        association: "HeTTV",
        shortName: "HeTTV",
        name: "Hessen",
        androPattern: "DE.WE.R4.07"
    },
    {
        id: "TTVMV",
        association: "TTVMV",
        shortName: "TTVMV",
        name: "Mecklenburg-Vorpommern",
        androPattern: "DE.NO.R6.08"
    },
    {
        id: "TTVN",
        association: "TTVN",
        shortName: "TTVN",
        name: "Niedersachsen",
        androPattern: "DE.NO.R2.09"
    },
    {
        id: "WTTV",
        association: "WTTV",
        shortName: "WTTV",
        name: "Nordrhein-Westfalen",
        androPattern: "DE.WE.R3.19"
    },
    {
        id: "PTTV",
        association: "PTTV",
        shortName: "PTTV",
        name: "Pfalz",
        androPattern: "DE.SW.R7.10"
    },
    {
        id: "RTTVR",
        association: "RTTVR",
        shortName: "RTTVR",
        name: "Rheinland/Rheinhessen",
        androPattern: "DE.SW.R7.12"
    },
    {
        id: "STTB",
        association: "STTB",
        shortName: "STTB",
        name: "Saarland",
        androPattern: "DE.SW.R7.13"
    },
    {
        id: "STTV",
        association: "STTV",
        shortName: "STTV",
        name: "Sachsen",
        androPattern: "DE.SU.R8.14"
    },
    {
        id: "TTVSA",
        association: "TTVSA",
        shortName: "TTVSA",
        name: "Sachsen-Anhalt",
        androPattern: "DE.SU.R8.15"
    },
    {
        id: "TTVSH",
        association: "TTVSH",
        shortName: "TTVSH",
        name: "Schleswig-Holstein",
        androPattern: "DE.NO.R6.16"
    },
    {
        id: "TTTV",
        association: "TTTV",
        shortName: "TTTV",
        name: "Thüringen",
        androPattern: "DE.SU.R8.18"
    }
];

function normalizeSearchValue(value: string): string {
    return value
        .trim()
        .toLowerCase()
        .normalize("NFD")
        .replace(/[\u0300-\u036f]/g, "")
        .replace(/&/g, "und")
        .replace(/[^a-z0-9]+/g, "");
}

export function normalizeSeason(value: string | undefined | null): string {
    const season = value?.trim();

    if (!season) {
        return DEFAULT_SEASON;
    }

    return season.replace(/\//g, "--");
}

export function resolveAssociation(value: string): AssociationReference | null {
    const normalized = normalizeSearchValue(value);

    if (!normalized) {
        return null;
    }

    return (
        ASSOCIATIONS.find((item) => {
            const candidates = [
                item.id,
                item.association,
                item.shortName,
                item.name
            ];

            return candidates.some(
                (candidate) => normalizeSearchValue(candidate) === normalized
            );
        }) ?? null
    );
}

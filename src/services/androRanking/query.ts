import { ANDRO_CHUNK_SIZE, type AndroGender, type AndroRankingFilter } from "../../mytt/androRanking.js";

/** Rows per page of the app. One fetch at myTT (100 rows) covers five app pages. */
export const ANDRO_PAGE_SIZE = 20;

export const ANDRO_MAX_PAGES = 15;

export const PAGES_PER_CHUNK = ANDRO_CHUNK_SIZE / ANDRO_PAGE_SIZE;

const ASSOCIATION_PATTERN = /^DE\.[A-Z]{2}\.R\d\.\d{2}$/;

const BIRTH_MIN = 1926;

export const TTR_MIN = 100;

export const TTR_MAX = 3000;

// The page offers birth years up to "year minus 5" (it starts with 2021).
export function birthMax(now = new Date()) {
    return now.getFullYear() - 5;
}

export type AndroRankingQuery = {
    country?: string;
    gender?: string;
    association?: string;
    birthFrom?: string;
    birthTo?: string;
    period?: string;
    page?: string;
};

type ParsedQuery =
    | { ok: true; filter: AndroRankingFilter; page: number }
    | { ok: false; message: string };

function parseInteger(value: string | undefined): number | null | "invalid" {
    if (value === undefined || value.trim() === "") {
        return null;
    }

    return /^\d{1,4}$/.test(value.trim()) ? Number(value.trim()) : "invalid";
}

export function parseGender(value: string | undefined): AndroGender | null {
    const gender = value?.trim().toLowerCase() || "all";

    return gender === "all" || gender === "male" || gender === "female" ? gender : null;
}

/**
 * Validates the ranking inputs and limits them to values myTT knows. Only as many different filters as there
 * are sensible combinations, so the cache works and nobody inflates the fetches.
 */
export function parseAndroRankingQuery(query: AndroRankingQuery, now = new Date()): ParsedQuery {
    const country = query.country?.trim().toUpperCase() || "DE";

    if (country !== "DE" && country !== "ALL") {
        return { ok: false, message: "country muss DE oder all sein." };
    }

    const gender = parseGender(query.gender);

    if (!gender) {
        return { ok: false, message: "gender muss all, male oder female sein." };
    }

    const association = query.association?.trim() || "all";

    if (association !== "all" && !ASSOCIATION_PATTERN.test(association)) {
        return { ok: false, message: "association muss all oder ein Verbands Pattern sein." };
    }

    const maxYear = birthMax(now);
    const birthFrom = parseInteger(query.birthFrom);
    const birthTo = parseInteger(query.birthTo);

    if (
        birthFrom === "invalid" ||
        birthTo === "invalid" ||
        (birthFrom !== null && (birthFrom < BIRTH_MIN || birthFrom > maxYear)) ||
        (birthTo !== null && (birthTo < BIRTH_MIN || birthTo > maxYear)) ||
        (birthFrom !== null && birthTo !== null && birthFrom > birthTo)
    ) {
        return { ok: false, message: `birthFrom und birthTo müssen Jahrgänge von ${BIRTH_MIN} bis ${maxYear} sein.` };
    }

    const period = query.period?.trim().toLowerCase() || "current";

    if (period !== "current" && period !== "previous") {
        return { ok: false, message: "period muss current oder previous sein." };
    }

    const page = parseInteger(query.page) ?? 1;

    if (page === "invalid" || page < 1 || page > ANDRO_MAX_PAGES) {
        return { ok: false, message: `page muss 1 bis ${ANDRO_MAX_PAGES} sein.` };
    }

    return {
        ok: true,
        page,
        filter: {
            country: country === "ALL" ? "all" : "DE",
            gender,
            association,
            birthFrom: birthFrom ?? BIRTH_MIN,
            birthTo: birthTo ?? maxYear,
            ttrFrom: TTR_MIN,
            ttrTo: TTR_MAX,
            currentRanking: period === "current"
        }
    };
}

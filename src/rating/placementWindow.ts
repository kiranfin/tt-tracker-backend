/**
 * Calculation for the "My placement" section of the Andro ranking. Pure functions without fetches so they can be tested. The service (services/androRanking.ts) only fetches what this calculation asks for.
 *
 * Background: without a login myTT shows at most 300 rows per filter and delivers them in fetches of 100. Whoever has the same Q-TTR gets consecutive ranks. The group with `ttr-range = q;q` (Germans, chosen gender) is therefore small enough to find the neighbors of a player: the first row reveals the start rank of the group, the own rank the position in the group.
 */

/** Rows above and below the own one that the section should show. */
export const PLACEMENT_RADIUS = 3;

/** Zeilen pro Abruf bei myTT. */
export const CHUNK_SIZE = 100;

/** myTT shows no more rows without a login. A group of this size is probably truncated. */
export const MAX_RANKING_ROWS = 300;

/** Upper limit for fetches per section (all cached). */
export const MAX_PLACEMENT_REQUESTS = 3;

/** Ranks of one gender count separately (`germanSexRank`), without a filter `germanRank` counts. */
export type PlacementGender = "all" | "male" | "female";

type RankedRow = {
    national_rank?: number | string | null;
    german_sex_rank?: number | string | null;
};

function toNumber(value: unknown): number | null {
    if (typeof value === "number" && Number.isFinite(value)) {
        return value;
    }

    if (typeof value === "string" && value.trim() !== "" && Number.isFinite(Number(value))) {
        return Number(value);
    }

    return null;
}

/** The rank of a row in the ranking of the filter: Germany overall or by gender. */
export function placementRankOf(row: RankedRow, gender: PlacementGender): number | null {
    return toNumber(gender === "all" ? row.national_rank : row.german_sex_rank);
}

/** Rows myTT shows in a group (the response states the total and the cap). */
export function reachableRows(total: number, maxRows: number | null): number {
    return maxRows !== null && maxRows > 0 ? Math.min(total, maxRows) : total;
}

/** The group reaches the cap: more rows may lie behind it that are not visible. */
export function isCappedGroup(rows: number): boolean {
    return rows >= MAX_RANKING_ROWS;
}

/**
 * Position of the player in the group (1 = first row), estimated from the ranks. The ranks have small gaps,
 * so the real position can be slightly lower. The service checks after the fetch and moves one fetch further
 * if needed.
 */
export function estimatePosition(ownRank: number, groupStartRank: number): number {
    return ownRank - groupStartRank + 1;
}

export function chunkOfPosition(position: number): number {
    return Math.max(1, Math.ceil(position / CHUNK_SIZE));
}

export function chunkCountOf(rows: number): number {
    return Math.max(1, Math.ceil(rows / CHUNK_SIZE));
}

/**
 * Which fetches of the group cover the section. The fetch with the player comes first (it is required), a
 * second one is only added if the section crosses a fetch boundary.
 */
export function planGroupChunks(position: number, rows: number, radius = PLACEMENT_RADIUS) {
    const clamped = Math.min(Math.max(position, 1), Math.max(rows, 1));
    const from = Math.max(1, clamped - radius);
    const to = Math.min(Math.max(rows, 1), clamped + radius);
    const own = chunkOfPosition(clamped);

    const others = [chunkOfPosition(from), chunkOfPosition(to)].filter((chunk) => chunk !== own);

    return { from, to, own, chunks: [own, ...new Set(others)] };
}

/**
 * How many rows above and below are missing at the edge of the group. These rows are in the neighboring group
 * (Q-TTR + 1 above, Q-TTR - 1 below). If the group hits the cap, nothing findable is missing below: its end
 * is not visible and the next group does not connect.
 */
export function neighbourShortfall(params: {
    position: number;
    rows: number;
    capped: boolean;
    radius?: number;
}) {
    const radius = params.radius ?? PLACEMENT_RADIUS;
    const above = Math.max(0, radius - (params.position - 1));
    const below = params.capped ? 0 : Math.max(0, radius - (params.rows - params.position));

    return { above, below };
}

/** The fetch the player is more likely in if he was not in the fetched one. Otherwise null. */
export function chunkToTryNext(params: {
    // Ranks of the rows of the fetched batch in its order (null: without rank).
    ranks: Array<number | null>;
    ownRank: number;
    chunk: number;
    chunkCount: number;
}): number | null {
    const known = params.ranks.filter((rank): rank is number => rank !== null);

    if (known.length === 0) {
        return null;
    }

    if (params.ownRank < Math.min(...known) && params.chunk > 1) {
        return params.chunk - 1;
    }

    if (params.ownRank > Math.max(...known) && params.chunk < params.chunkCount) {
        return params.chunk + 1;
    }

    return null;
}

/**
 * Cuts the section from the fetched rows of the group (sorted by position, also with gaps between fetches).
 * Returns only contiguous rows around the own one.
 */
export function sliceWindow<T extends { position?: number | string | null }>(
    rows: T[],
    selfPosition: number,
    radius = PLACEMENT_RADIUS
): T[] {
    return rows.filter((row) => {
        const position = toNumber(row.position);

        return position !== null && position >= selfPosition - radius && position <= selfPosition + radius;
    });
}

import { cacheKeys } from "../../cacheKeys.js";
import { getAndroRankingChunk, type AndroRankingFilter } from "../../mytt/androRanking.js";
import { MAX_RANKING_ROWS, reachableRows } from "../../rating/placementWindow.js";
import type { AndroRankingChunk } from "../../schemas.js";
import { readByPolicy, type ServiceResult } from "../read.js";
import { PAGES_PER_CHUNK, ANDRO_PAGE_SIZE, ANDRO_MAX_PAGES } from "./query.js";

export function readChunk(filter: AndroRankingFilter, chunk: number): Promise<ServiceResult<AndroRankingChunk>> {
    return readByPolicy({
        kind: "ANDRO_RANKING",
        key: cacheKeys.androRanking(filter, chunk),
        load: () => getAndroRankingChunk(filter, chunk)
    });
}

/**
 * One page (20 rows) of the ranking. The matching fetch of 100 rows comes from the cache, pages 1 to 5
 * together cost one fetch at myTT, all 15 at most three.
 */
export async function getAndroRankingPage(filter: AndroRankingFilter, page: number) {
    const chunkNumber = Math.ceil(page / PAGES_PER_CHUNK);
    const { value, meta } = await readChunk(filter, chunkNumber);

    const rows = reachableRows(value.total, value.max_rows);
    const offset = ((page - 1) % PAGES_PER_CHUNK) * ANDRO_PAGE_SIZE;

    return {
        value: {
            entries: value.entries.slice(offset, offset + ANDRO_PAGE_SIZE),
            page,
            pageSize: ANDRO_PAGE_SIZE,
            pages: Math.min(ANDRO_MAX_PAGES, Math.ceil(rows / ANDRO_PAGE_SIZE)),
            total: Math.min(rows, MAX_RANKING_ROWS),
            associations: value.associations
        },
        meta
    };
}

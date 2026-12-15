import { cacheKeys } from "../cacheKeys.js";
import { searchClubs, searchPlayers } from "../mytt/search.js";
import type { ClubSearchResponse, PlayerSearchResponse } from "../schemas.js";
import { searchKnownClubs, searchKnownPlayers } from "../sources/knownSearch.js";
import { readByPolicy, type ResponseMeta, type ServiceResult } from "./read.js";

export type SearchParams = {
    query: string;
    page: number;
    pagesize: number;
};

// Response from the emergency search (only already known players or clubs).
const KNOWN_RESULTS_META: ResponseMeta = {
    source: "stale",
    origin: "upstream",
    fetchedAt: null,
    fallback: "known_results"
};

/**
 * Player search. If myTischtennis is down, already known players come from the cache. If there are none
 * either, the original error is thrown. `onError` reports it beforehand (logging of the route).
 */
export async function getPlayerSearch(
    params: SearchParams,
    onError?: (error: unknown) => void
): Promise<ServiceResult<PlayerSearchResponse>> {
    try {
        return await readByPolicy({
            kind: "PLAYER_SEARCH",
            key: cacheKeys.playerSearch(params.query, params.page, params.pagesize),
            load: () => searchPlayers(params)
        });
    } catch (error) {
        onError?.(error);

        const known = searchKnownPlayers(params);

        if (known.results.length > 0) {
            return { value: known, meta: KNOWN_RESULTS_META };
        }

        throw error;
    }
}

export async function getClubSearch(
    params: SearchParams,
    onError?: (error: unknown) => void
): Promise<ServiceResult<ClubSearchResponse>> {
    try {
        return await readByPolicy({
            kind: "CLUB_SEARCH",
            key: cacheKeys.clubSearch(params.query, params.page, params.pagesize),
            load: () => searchClubs(params)
        });
    } catch (error) {
        onError?.(error);

        const known = searchKnownClubs(params);

        if (known.results.length > 0) {
            return { value: known, meta: KNOWN_RESULTS_META };
        }

        throw error;
    }
}

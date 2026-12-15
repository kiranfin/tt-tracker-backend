import { AndroRankingChunkSchema } from "../../schemas.js";
import type { AndroRankingChunk, ClubPlayersResponse } from "../../schemas.js";
import { parseUpstream } from "../../upstream/parse.js";
import { getRouteDataWithHtmlFallback } from "../request.js";
import { asNullableNumber, asNullableString, asRecord } from "../values.js";
import { type ResolvedAndroClubNrStore, getInitialAndroClubNrResolution, findAndroClubNrCandidates } from "./clubNr.js";
import { fetchAndroRankingRaw, type AndroRankingFilter, buildAndroRankingFilterParams, ANDRO_RANKING_PATH, ANDRO_RANKING_HEADERS } from "./request.js";
import { getAndroEntriesCount, normalizeAndroRankingResponse, findAndroRankingBlock, normalizeAndroEntry } from "./response.js";

export async function getClubPlayersFromAndroRanking(params: {
    organization: string;
    clubNumber: string;
    androClubNr?: string;
    clubName?: string;
    resolved?: ResolvedAndroClubNrStore;
    // Do not run the candidate search (up to 8 further requests in a row) here, report it to the caller, who
    // catches up in the background. Until then the unresolved answer is returned.
    deferCandidateSearch?: () => void;
}): Promise<ClubPlayersResponse> {
    const organization = params.organization.trim().toUpperCase();

    const initialResolution = getInitialAndroClubNrResolution({
        organization,
        clubNumber: params.clubNumber,
        androClubNr: params.androClubNr,
        resolved: params.resolved
    });

    const initial = await fetchAndroRankingRaw({
        organization,
        androClubNr: initialResolution.clubNr
    });

    const initialEntriesCount = getAndroEntriesCount(initial.raw);

    if (initialEntriesCount > 0 || params.androClubNr?.trim()) {
        if (
            initialEntriesCount > 0 &&
            initialResolution.source !== "explicit"
        ) {
            params.resolved?.set(organization, params.clubNumber, initialResolution.clubNr);
        }

        return normalizeAndroRankingResponse({
            value: initial.raw,
            organization,
            clickttClubId: params.clubNumber,
            androClubNr: initialResolution.clubNr,
            sourcePath: initial.sourcePath,
            resolutionSource: initialResolution.source
        });
    }

    // An outdated override or remembered value must not prevent the click-tt number from applying itself.
    if (initialResolution.clubNr !== params.clubNumber) {
        const direct = await fetchAndroRankingRaw({
            organization,
            androClubNr: params.clubNumber
        });

        if (getAndroEntriesCount(direct.raw) > 0) {
            params.resolved?.set(organization, params.clubNumber, params.clubNumber);

            return normalizeAndroRankingResponse({
                value: direct.raw,
                organization,
                clickttClubId: params.clubNumber,
                androClubNr: params.clubNumber,
                sourcePath: direct.sourcePath,
                resolutionSource: "direct"
            });
        }
    }

    if (params.deferCandidateSearch) {
        params.deferCandidateSearch();

        return normalizeAndroRankingResponse({
            value: initial.raw,
            organization,
            clickttClubId: params.clubNumber,
            androClubNr: initialResolution.clubNr,
            sourcePath: initial.sourcePath,
            resolutionSource: "unresolved"
        });
    }

    const candidates = await findAndroClubNrCandidates({
        organization,
        clubName: params.clubName
    });

    for (const candidate of candidates) {
        if (candidate.clubNr === initialResolution.clubNr) {
            continue;
        }

        const candidateResult = await fetchAndroRankingRaw({
            organization,
            androClubNr: candidate.clubNr
        });

        if (getAndroEntriesCount(candidateResult.raw) > 0) {
            params.resolved?.set(organization, params.clubNumber, candidate.clubNr);

            return normalizeAndroRankingResponse({
                value: candidateResult.raw,
                organization,
                clickttClubId: params.clubNumber,
                androClubNr: candidate.clubNr,
                sourcePath: candidateResult.sourcePath,
                resolutionSource: "dynamic_search"
            });
        }
    }

    return normalizeAndroRankingResponse({
        value: initial.raw,
        organization,
        clickttClubId: params.clubNumber,
        androClubNr: initialResolution.clubNr,
        sourcePath: initial.sourcePath,
        resolutionSource: "unresolved"
    });
}

function readAndroAssociations(block: Record<string, unknown>) {
    const list = asRecord(block.regions).associations;

    if (!Array.isArray(list)) {
        return [];
    }

    return list.flatMap((item) => {
        const record = asRecord(item);
        const name = asNullableString(record.name);
        const pattern = asNullableString(record.pattern);

        return name && pattern ? [{ name, pattern }] : [];
    });
}

/**
 * One fetch of the ranking: up to 100 rows from `(chunk - 1) * 100` in the filter. Without a login myTT shows
 * at most `maxRows` rows (300), so fetches 1 to 3 exist.
 */
export async function getAndroRankingChunk(
    filter: AndroRankingFilter,
    chunk: number
): Promise<AndroRankingChunk> {
    const searchParams = buildAndroRankingFilterParams(filter, chunk);

    const raw = await getRouteDataWithHtmlFallback({
        name: "andro_ranking_list",
        path: ANDRO_RANKING_PATH,
        searchParams,
        schema: {
            parse: (value) => value
        },
        extraHeaders: ANDRO_RANKING_HEADERS
    });

    const block = findAndroRankingBlock(raw);
    const rawEntries = Array.isArray(block?.entries) ? block.entries : [];

    const entries = rawEntries.map((rawEntry) =>
        normalizeAndroEntry(rawEntry, { organization: null, clubNr: null, clickttClubId: null })
    );

    return parseUpstream(
        AndroRankingChunkSchema,
        {
            entries,
            total: asNullableNumber(block?.resultLength) ?? entries.length,
            max_rows: asNullableNumber(block?.maxRows),
            associations: block ? readAndroAssociations(block) : []
        },
        "andro_ranking_list"
    );
}

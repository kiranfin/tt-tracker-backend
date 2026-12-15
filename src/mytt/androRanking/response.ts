import { ClubPlayersResponseSchema } from "../../schemas.js";
import type { ClubPlayersResponse } from "../../schemas.js";
import { parseUpstream } from "../../upstream/parse.js";
import { asNullableNumber, asNullableString, asRecord } from "../values.js";
import { type AndroClubNrResolutionSource } from "./clubNr.js";

function normalizeAndroGender(value: unknown): string | null {
    const gender = asNullableString(value);

    if (gender === "male") {
        return "m";
    }

    if (gender === "female") {
        return "w";
    }

    return gender;
}

function getAndroRankingRoot(value: unknown): Record<string, unknown> {
    const direct = asRecord(value);

    if (Object.keys(asRecord(direct.blockLoaderData)).length > 0) {
        return direct;
    }

    const pageContent = asRecord(direct.pageContent);

    if (Object.keys(asRecord(pageContent.blockLoaderData)).length > 0) {
        return pageContent;
    }

    return direct;
}

export function findAndroRankingBlock(value: unknown): Record<string, unknown> | null {
    const root = getAndroRankingRoot(value);
    const blockLoaderData = asRecord(root.blockLoaderData);

    for (const block of Object.values(blockLoaderData)) {
        const record = asRecord(block);

        if (Array.isArray(record.entries)) {
            return record;
        }
    }

    return null;
}

export function getAndroEntriesCount(value: unknown) {
    const block = findAndroRankingBlock(value);
    const entries = Array.isArray(block?.entries) ? block.entries : [];

    return entries.length;
}

/**
 * Maps one row of the Andro ranking to the app shape. The club list and the ranking use the same mapping.
 * `position` is the rank in the requested filter (for the club list the rank within the club).
 */
export function normalizeAndroEntry(
    rawEntry: unknown,
    fallback: {
        // Association and club number if the row does not carry them itself (club list: the requested ones).
        organization: string | null;
        clubNr: string | null;
        clickttClubId: string | null;
    }
) {
    const entry = asRecord(rawEntry);

    const firstname = asNullableString(entry.firstname) ?? "";
    const lastname = asNullableString(entry.lastname) ?? "";
    const fullName = `${firstname} ${lastname}`.trim();

    const personId = asNullableString(entry.personId);
    const externalId = asNullableString(entry.external_id);
    const association = asNullableString(entry.fedNickname) ?? fallback.organization;
    const clubNr = asNullableString(entry.clubNr) ?? fallback.clubNr;
    const position = asNullableNumber(entry.position);
    const rankingIdentity = personId ?? (fullName.length > 0 ? fullName : "unknown");

    return {
        person_id: personId,
        internal_id: personId,

        firstname,
        lastname,
        full_name: fullName,

        ttr: asNullableNumber(entry.fedRank),
        qttr: asNullableNumber(entry.fedRank),
        player_qttr: asNullableNumber(entry.fedRank),

        rank: position,
        club_rank: position,
        position,
        global_rank: asNullableNumber(entry.rank),
        national_rank: asNullableNumber(entry.germanRank),

        gender: normalizeAndroGender(entry.gender),
        gender_raw: asNullableString(entry.gender),
        country: asNullableString(entry.country),
        continent: asNullableString(entry.continent),

        club_nr: clubNr,
        clicktt_club_id: fallback.clickttClubId,
        club_name: asNullableString(entry.clubName),
        association,

        match_count: asNullableNumber(entry.matchCount),
        few_games: asNullableNumber(entry.fewGames),
        last_year_no_games: asNullableString(entry.lastYearNoGames),

        club_sex_rank: asNullableNumber(entry.clubSexRank),
        german_sex_rank: asNullableNumber(entry.germanSexRank),

        external_id: externalId,
        player_url: externalId
            ? `https://www.mytischtennis.de/community/external-profile?user-id=${externalId}`
            : null,

        ranking_id: [association, clubNr, position ?? "unknown", rankingIdentity].join(":")
    };
}

export function normalizeAndroRankingResponse(params: {
    value: unknown;
    organization: string;
    clickttClubId: string;
    androClubNr: string;
    sourcePath: string;
    resolutionSource: AndroClubNrResolutionSource;
}): ClubPlayersResponse {
    const root = getAndroRankingRoot(params.value);
    const block = findAndroRankingBlock(params.value);

    if (!block) {
        return parseUpstream(ClubPlayersResponseSchema, {
            data: [],
            pagination: {
                page: 1,
                page_size: 100,
                pages_count: 0,
                total_count: 0,
                max_rows: null
            },
            access_level: asNullableString(root.userContentAccessLevel),
            source_path: params.sourcePath,
            page_url: asNullableString(root.pageUrl),
            resolved_club_nr: params.androClubNr,
            requested_club_nr: params.clickttClubId,
            resolution_source: params.resolutionSource,
            error: null
        }, "andro_ranking");
    }

    const entries = Array.isArray(block.entries) ? block.entries : [];

    const data = entries.map((rawEntry) =>
        normalizeAndroEntry(rawEntry, {
            organization: params.organization,
            clubNr: params.androClubNr,
            clickttClubId: params.clickttClubId
        })
    );

    return parseUpstream(ClubPlayersResponseSchema, {
        data,
        pagination: {
            page: (asNullableNumber(block.currentPage) ?? 0) + 1,
            page_size: asNullableNumber(block.resultsPerPage) ?? 100,
            pages_count: asNullableNumber(block.numberOfPages) ?? 0,
            total_count: asNullableNumber(block.resultLength) ?? data.length,
            max_rows: asNullableNumber(block.maxRows)
        },
        access_level: asNullableString(root.userContentAccessLevel),
        source_path: params.sourcePath,
        page_url: asNullableString(root.pageUrl),
        resolved_club_nr: params.androClubNr,
        requested_club_nr: params.clickttClubId,
        resolution_source: params.resolutionSource,
        error: null
    }, "andro_ranking");
}

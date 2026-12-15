import { type AndroGender, type AndroRankingFilter } from "../../mytt/androRanking.js";
import { findPlayerInClubList, toPublicRanks } from "../../mytt/rating.js";
import { asNullableNumber } from "../../mytt/values.js";
import { MAX_PLACEMENT_REQUESTS, PLACEMENT_RADIUS, chunkCountOf, chunkOfPosition, chunkToTryNext, estimatePosition, isCappedGroup, neighbourShortfall, placementRankOf, planGroupChunks, reachableRows, sliceWindow } from "../../rating/placementWindow.js";
import type { AndroRankingEntry } from "../../schemas.js";
import { type ResponseMeta } from "../read.js";
import { lookupPublicPlayer } from "../rating.js";
import { TTR_MIN, TTR_MAX, birthMax } from "./query.js";
import { readChunk } from "./page.js";

export type PlacementRow = {
    // Rank in the ranking of the filter (Germany overall or by gender).
    rank: number | null;
    is_self: boolean;
    entry: AndroRankingEntry;
};

function toRow(entry: AndroRankingEntry, gender: AndroGender, isSelf: boolean): PlacementRow {
    return { rank: placementRankOf(entry, gender), is_self: isSelf, entry };
}

function toNumber(value: unknown): number | null {
    return typeof value === "number" && Number.isFinite(value) ? value : null;
}

/**
 * Section around the own placement in the German ranking. The own rank comes from the club list (mostly
 * already cached). The neighbors are in the group with the same Q-TTR: its first row reveals the start rank,
 * which gives the position of the player and thus the fetch he is in. If neighbors are missing at the edge of
 * the group, they come from the group with Q-TTR + 1 (above) or - 1 (below). At most three fetches at myTT
 * (all cached), whatever is missing beyond that is left out.
 */
export async function getAndroPlacement(params: {
    nuid: string;
    name?: string;
    organization?: string;
    clubNumber?: string;
    clubName?: string;
    gender: AndroGender;
}) {
    const hit = await lookupPublicPlayer(params);

    if (!hit) {
        return {
            value: {
                found: false as const,
                gender: params.gender,
                in_filter: false,
                ttr: null,
                rank: null,
                ranks: null,
                club: null,
                rows: [] as PlacementRow[],
                beyond_limit: false
            },
            meta: { source: "upstream" } satisfies ResponseMeta
        };
    }

    const { player } = hit;
    const gender = params.gender;
    const ttr = asNullableNumber(player.ttr);
    const ownRank = placementRankOf(player, gender);
    const selfRow = toRow(player, gender, true);

    const result = (
        rows: PlacementRow[],
        extra: { inFilter?: boolean; beyondLimit?: boolean; meta?: ResponseMeta } = {}
    ) => ({
        value: {
            found: true as const,
            gender,
            in_filter: extra.inFilter ?? true,
            ttr,
            rank: ownRank,
            ranks: toPublicRanks(player, hit.clubSize),
            club: hit.club,
            rows,
            beyond_limit: extra.beyondLimit ?? false
        },
        meta: extra.meta ?? hit.meta
    });

    // The ranking only counts one gender: a player of the other gender does not appear in it.
    const wantedGender = gender === "male" ? "m" : gender === "female" ? "w" : null;

    if (wantedGender && player.gender !== wantedGender) {
        return result([], { inFilter: false });
    }

    // The page only knows Q-TTR from 100 to 3000.
    if (ttr === null || ttr < TTR_MIN || ttr > TTR_MAX || ownRank === null) {
        return result([selfRow]);
    }

    const groupFilter = (value: number): AndroRankingFilter => ({
        country: "DE",
        gender,
        association: "all",
        birthFrom: 1926,
        birthTo: birthMax(),
        ttrFrom: value,
        ttrTo: value,
        currentRanking: true
    });

    let requests = 0;

    const fetchChunk = async (value: number, chunk: number) => {
        requests += 1;

        return readChunk(groupFilter(value), chunk);
    };

    const first = await fetchChunk(ttr, 1);
    const rows = reachableRows(first.value.total, first.value.max_rows);
    const startRank = first.value.entries[0] ? placementRankOf(first.value.entries[0], gender) : null;

    if (rows === 0 || startRank === null) {
        return result([selfRow], { meta: first.meta });
    }

    const capped = isCappedGroup(rows);
    const chunkCount = chunkCountOf(rows);
    const estimate = estimatePosition(ownRank, startRank);
    const loaded = new Map<number, AndroRankingEntry[]>([[1, first.value.entries]]);

    let self = findPlayerInClubList(first.value.entries, params.nuid);
    let next: number | null = self ? null : chunkOfPosition(Math.min(Math.max(estimate, 1), rows));

    // The ranks have small gaps: if the player is not in the expected fetch, go one further in the direction
    // his ranks point.
    while (!self && next !== null && !loaded.has(next) && requests < MAX_PLACEMENT_REQUESTS) {
        const current: number = next;
        const chunk = await fetchChunk(ttr, current);

        loaded.set(current, chunk.value.entries);
        self = findPlayerInClubList(chunk.value.entries, params.nuid);

        next = self
            ? null
            : chunkToTryNext({
                  ranks: chunk.value.entries.map((entry) => placementRankOf(entry, gender)),
                  ownRank,
                  chunk: current,
                  chunkCount
              });
    }

    const selfPosition = self ? toNumber(self.position) : null;

    if (!self || selfPosition === null) {
        // Beyond row 300 of the group, or the group does not show the player: only the own row.
        return result([selfRow], { beyondLimit: estimate > rows, meta: first.meta });
    }

    // The section can cross a fetch boundary.
    for (const chunk of planGroupChunks(selfPosition, rows).chunks) {
        if (!loaded.has(chunk) && requests < MAX_PLACEMENT_REQUESTS) {
            loaded.set(chunk, (await fetchChunk(ttr, chunk)).value.entries);
        }
    }

    const groupRows = [...loaded.entries()]
        .sort(([left], [right]) => left - right)
        .flatMap(([, entries]) => entries);

    const windowRows = sliceWindow(groupRows, selfPosition, PLACEMENT_RADIUS).map((entry) =>
        toRow(entry, gender, findPlayerInClubList([entry], params.nuid) !== null)
    );

    const shortfall = neighbourShortfall({
        position: selfPosition,
        rows,
        capped,
        radius: PLACEMENT_RADIUS
    });

    const above: PlacementRow[] = [];
    const below: PlacementRow[] = [];

    // Above: end of the group with Q-TTR + 1. If it is larger than one fetch, its last fetch is needed.
    if (shortfall.above > 0 && startRank > 1 && ttr < TTR_MAX && requests < MAX_PLACEMENT_REQUESTS) {
        const head = await fetchChunk(ttr + 1, 1);
        const neighbourRows = reachableRows(head.value.total, head.value.max_rows);

        if (neighbourRows > 0 && !isCappedGroup(neighbourRows)) {
            const lastChunk = chunkCountOf(neighbourRows);

            const tail =
                lastChunk === 1
                    ? head.value.entries
                    : requests < MAX_PLACEMENT_REQUESTS
                      ? (await fetchChunk(ttr + 1, lastChunk)).value.entries
                      : [];

            above.push(...tail.slice(-shortfall.above).map((entry) => toRow(entry, gender, false)));
        }
    }

    // Below: start of the group with Q-TTR - 1.
    if (shortfall.below > 0 && ttr > TTR_MIN && requests < MAX_PLACEMENT_REQUESTS) {
        const head = await fetchChunk(ttr - 1, 1);

        below.push(
            ...head.value.entries.slice(0, shortfall.below).map((entry) => toRow(entry, gender, false))
        );
    }

    return result([...above, ...windowRows, ...below], { meta: first.meta });
}

import { cacheKeys } from "../cacheKeys.js";
import {
    ANDRO_CHUNK_SIZE,
    getAndroRankingChunk,
    type AndroGender,
    type AndroRankingFilter
} from "../mytt/androRanking.js";
import { findPlayerInClubList, toPublicRanks } from "../mytt/rating.js";
import { asNullableNumber } from "../mytt/values.js";
import {
    MAX_PLACEMENT_REQUESTS,
    MAX_RANKING_ROWS,
    PLACEMENT_RADIUS,
    chunkCountOf,
    chunkOfPosition,
    chunkToTryNext,
    estimatePosition,
    isCappedGroup,
    neighbourShortfall,
    placementRankOf,
    planGroupChunks,
    reachableRows,
    sliceWindow
} from "../rating/placementWindow.js";
import type { AndroRankingChunk, AndroRankingEntry } from "../schemas.js";
import { readByPolicy, type ResponseMeta, type ServiceResult } from "./read.js";
import { lookupPublicPlayer } from "./rating.js";

/** Zeilen pro Seite der App. Ein Abruf bei myTT (100 Zeilen) deckt fünf App Seiten ab. */
export const ANDRO_PAGE_SIZE = 20;
export const ANDRO_MAX_PAGES = 15;
const PAGES_PER_CHUNK = ANDRO_CHUNK_SIZE / ANDRO_PAGE_SIZE;

const ASSOCIATION_PATTERN = /^DE\.[A-Z]{2}\.R\d\.\d{2}$/;

const BIRTH_MIN = 1926;
const TTR_MIN = 100;
const TTR_MAX = 3000;

// Die Seite bietet Jahrgänge bis "Jahr minus 5" an (sie startet mit 2021).
function birthMax(now = new Date()) {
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
 * Prüft die Eingaben der Rangliste und begrenzt sie auf Werte, die myTT kennt. Nur so viele verschiedene
 * Filter, wie es sinnvolle Kombinationen gibt, damit der Cache greift und niemand die Abrufe aufbläht.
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

function readChunk(filter: AndroRankingFilter, chunk: number): Promise<ServiceResult<AndroRankingChunk>> {
    return readByPolicy({
        kind: "ANDRO_RANKING",
        key: cacheKeys.androRanking(filter, chunk),
        load: () => getAndroRankingChunk(filter, chunk)
    });
}

/**
 * Eine Seite (20 Zeilen) der Rangliste. Der passende Abruf zu 100 Zeilen kommt aus dem Cache, die Seiten
 * 1 bis 5 kosten zusammen also einen Abruf bei myTT, alle 15 höchstens drei.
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

export type PlacementRow = {
    // Platz in der Wertung des Filters (Deutschland gesamt oder nach Geschlecht).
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
 * Ausschnitt um die eigene Platzierung in der deutschen Rangliste. Der eigene Platz kommt aus der Vereinsliste
 * (meist schon im Cache). Die Nachbarn stehen in der Gruppe mit demselben Q-TTR: Deren erste Zeile verrät den
 * Startplatz, daraus ergibt sich die Position des Spielers und damit der Abruf, in dem er steht. Fehlen am
 * Rand der Gruppe Nachbarn, kommen sie aus der Gruppe mit Q-TTR + 1 (oben) bzw. - 1 (unten). Höchstens drei
 * Abrufe bei myTT (alle gecacht), was darüber hinaus fehlt, bleibt weg.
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
    const selfRow = toRow(player as AndroRankingEntry, gender, true);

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

    // Die Wertung zählt nur ein Geschlecht: ein Spieler des anderen taucht darin nicht auf.
    const wantedGender = gender === "male" ? "m" : gender === "female" ? "w" : null;

    if (wantedGender && player.gender !== wantedGender) {
        return result([], { inFilter: false });
    }

    // Die Seite kennt nur Q-TTR von 100 bis 3000.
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

    let self = findPlayerInClubList(first.value.entries, params.nuid) as AndroRankingEntry | null;
    let next: number | null = self ? null : chunkOfPosition(Math.min(Math.max(estimate, 1), rows));

    // Die Plätze haben kleine Lücken: Steht der Spieler nicht im erwarteten Abruf, einen weiter in die
    // Richtung, in die seine Plätze zeigen.
    while (!self && next !== null && !loaded.has(next) && requests < MAX_PLACEMENT_REQUESTS) {
        const current: number = next;
        const chunk = await fetchChunk(ttr, current);

        loaded.set(current, chunk.value.entries);
        self = findPlayerInClubList(chunk.value.entries, params.nuid) as AndroRankingEntry | null;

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
        // Hinter Zeile 300 der Gruppe, oder die Gruppe zeigt den Spieler nicht: nur die eigene Zeile.
        return result([selfRow], { beyondLimit: estimate > rows, meta: first.meta });
    }

    // Der Ausschnitt kann über eine Abruf Grenze reichen.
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

    // Oben: Ende der Gruppe mit Q-TTR + 1. Ist sie größer als ein Abruf, braucht es deren letzten Abruf.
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

    // Unten: Anfang der Gruppe mit Q-TTR - 1.
    if (shortfall.below > 0 && ttr > TTR_MIN && requests < MAX_PLACEMENT_REQUESTS) {
        const head = await fetchChunk(ttr - 1, 1);

        below.push(
            ...head.value.entries.slice(0, shortfall.below).map((entry) => toRow(entry, gender, false))
        );
    }

    return result([...above, ...windowRows, ...below], { meta: first.meta });
}

import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { after, afterEach, beforeEach, describe, it } from "node:test";
import {
    ANDRO_RANKING_HEADERS,
    buildAndroRankingFilterParams,
    getAndroRankingChunk,
    normalizeAndroEntry,
    type AndroRankingFilter
} from "../src/mytt/androRanking.js";
import {
    CHUNK_SIZE,
    MAX_RANKING_ROWS,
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
} from "../src/rating/placementWindow.js";
import {
    getAndroPlacement,
    getAndroRankingPage,
    parseAndroRankingQuery
} from "../src/services/androRanking.js";
import { resetBreakersForTests } from "../src/upstream/rateLimiter.js";

const fixture = JSON.parse(
    readFileSync(new URL("./fixtures/andro-ranking-loader.json", import.meta.url), "utf8")
);

const FILTER: AndroRankingFilter = {
    country: "DE",
    gender: "all",
    association: "all",
    birthFrom: 1926,
    birthTo: 2021,
    ttrFrom: 1500,
    ttrTo: 1500,
    currentRanking: true
};

type Hit = { searchParams: URLSearchParams; headers: Headers };

const originalFetch = globalThis.fetch;
let hits: Hit[] = [];

function stubFetch(handler: (params: URLSearchParams) => unknown) {
    hits = [];

    globalThis.fetch = (async (input: string | URL | Request, init?: RequestInit) => {
        const url = new URL(typeof input === "string" || input instanceof URL ? input : input.url);

        hits.push({ searchParams: url.searchParams, headers: new Headers(init?.headers) });

        return new Response(JSON.stringify(handler(url.searchParams)), {
            status: 200,
            headers: { "content-type": "application/json" }
        });
    }) as typeof fetch;
}

beforeEach(() => {
    resetBreakersForTests();
});

afterEach(() => {
    globalThis.fetch = originalFetch;
    resetBreakersForTests();
});

after(() => {
    globalThis.fetch = originalFetch;
});

/** Antwort der Seite mit den angegebenen Zeilen (Form wie die echte Antwort, siehe Fixture). */
function loader(entries: unknown[], total = entries.length) {
    const [key, block] = Object.entries(fixture.pageContent.blockLoaderData)[0] as [string, Record<string, unknown>];

    return {
        ...fixture,
        pageContent: {
            blockLoaderData: {
                [key]: { ...block, entries, resultLength: total, maxRows: total }
            }
        }
    };
}

/** Eine Gruppe mit gleichem Q-TTR: Plätze zählen ab `startRank` hoch, die Position ab 1. */
function group(params: { size: number; startRank: number; ttr: number; firstId?: number; gender?: string }) {
    return Array.from({ length: params.size }, (_, index) => ({
        rank: 40000 + index,
        clubNr: "1",
        gender: params.gender ?? "male",
        country: "Deutschland",
        fedRank: params.ttr,
        clubName: "TTV Test",
        firstname: "Spieler",
        lastname: String((params.firstId ?? 0) + index),
        personId: `NU${(params.firstId ?? 0) + index}`,
        position: index + 1,
        germanRank: params.startRank + index,
        germanSexRank: params.startRank + index,
        fedNickname: "TTBW"
    }));
}

function chunkOf(entries: unknown[], params: URLSearchParams) {
    const chunk = Number(params.get("page"));

    return entries.slice((chunk - 1) * CHUNK_SIZE, chunk * CHUNK_SIZE);
}

describe("normalizeAndroEntry", () => {
    it("maps a row of the loader and keeps the position in the filter", () => {
        const block = Object.values(fixture.pageContent.blockLoaderData)[0] as { entries: unknown[] };
        const entry = normalizeAndroEntry(block.entries[0], {
            organization: null,
            clubNr: null,
            clickttClubId: null
        });

        assert.equal(entry.person_id, "NU900001");
        assert.equal(entry.full_name, "Anna Muster");
        assert.equal(entry.ttr, 1500);
        assert.equal(entry.position, 1);
        assert.equal(entry.national_rank, 38375);
        assert.equal(entry.german_sex_rank, 1648);
        assert.equal(entry.global_rank, 38375);
        assert.equal(entry.gender, "w");
        assert.equal(entry.association, "HeTTV");
        assert.equal(entry.clicktt_club_id, null);
    });

    it("falls back to the given association and club number for the club list", () => {
        const entry = normalizeAndroEntry(
            { personId: "NU1", fedRank: 1200, position: 4 },
            { organization: "TTBW", clubNr: "08065", clickttClubId: "2055064" }
        );

        assert.equal(entry.association, "TTBW");
        assert.equal(entry.club_nr, "08065");
        assert.equal(entry.clicktt_club_id, "2055064");
        assert.equal(entry.rank, 4);
        assert.equal(entry.club_rank, 4);
        assert.equal(entry.ranking_id, "TTBW:08065:4:NU1");
    });
});

describe("getAndroRankingChunk", () => {
    it("reads rows, totals and the association list from the real response shape", async () => {
        stubFetch(() => fixture);

        const chunk = await getAndroRankingChunk(FILTER, 1);

        assert.equal(chunk.entries.length, 7);
        assert.equal(chunk.total, 218);
        assert.equal(chunk.max_rows, 218);
        assert.equal(chunk.entries[0]!.position, 1);
        assert.equal(chunk.entries[6]!.national_rank, null);
        assert.equal(chunk.associations.length, 18);
        assert.deepEqual(chunk.associations.find((item) => item.name === "TTBW"), {
            name: "TTBW",
            pattern: "DE.SW.R5.20"
        });
    });

    it("sends the filter as myTT expects it, with the curl user agent", async () => {
        stubFetch(() => fixture);

        await getAndroRankingChunk({ ...FILTER, gender: "female", association: "DE.SW.R5.20" }, 2);

        const params = hits[0]!.searchParams;

        assert.equal(hits[0]!.headers.get("user-agent"), ANDRO_RANKING_HEADERS["user-agent"]);
        assert.equal(params.get("_data"), "routes/$");
        assert.equal(params.get("page"), "2");
        assert.equal(params.get("results-per-page"), "100");
        assert.equal(params.get("gender"), "w");
        assert.equal(params.get("as"), "DE.SW.R5.20");
        assert.equal(params.get("all-players"), "on");
    });
});

describe("buildAndroRankingFilterParams", () => {
    it("uses the German ranking for DE and the world list for all", () => {
        const german = buildAndroRankingFilterParams(FILTER, 1);
        const world = buildAndroRankingFilterParams({ ...FILTER, country: "all" }, 1);

        assert.equal(german.get("country"), "Deutschland");
        assert.equal(german.get("germans-ranking"), "on");
        assert.equal(world.get("country"), "all");
        assert.equal(world.has("germans-ranking"), false);
    });

    it("maps genders, ranges and the period", () => {
        const params = buildAndroRankingFilterParams(
            { ...FILTER, gender: "male", birthFrom: 2008, birthTo: 2021, ttrFrom: 100, ttrTo: 3000, currentRanking: false },
            3
        );

        assert.equal(params.get("gender"), "m");
        assert.equal(params.get("birth-range"), "2008;2021");
        assert.equal(params.get("ttr-range"), "100;3000");
        assert.equal(params.get("current-ranking"), "no");
        assert.equal(params.get("page"), "3");
    });
});

describe("parseAndroRankingQuery", () => {
    const now = new Date("2026-12-03T12:00:00Z");

    it("fills defaults: German list, all genders, full range, current Q-TTR, first page", () => {
        const parsed = parseAndroRankingQuery({}, now);

        assert.ok(parsed.ok);
        assert.deepEqual(parsed.filter, {
            country: "DE",
            gender: "all",
            association: "all",
            birthFrom: 1926,
            birthTo: 2021,
            ttrFrom: 100,
            ttrTo: 3000,
            currentRanking: true
        });
        assert.equal(parsed.page, 1);
    });

    it("accepts a full filter", () => {
        const parsed = parseAndroRankingQuery(
            {
                country: "all",
                gender: "female",
                association: "DE.SW.R5.20",
                birthFrom: "2008",
                birthTo: "2014",
                period: "previous",
                page: "15"
            },
            now
        );

        assert.ok(parsed.ok);
        assert.equal(parsed.filter.country, "all");
        assert.equal(parsed.filter.association, "DE.SW.R5.20");
        assert.equal(parsed.filter.birthFrom, 2008);
        assert.equal(parsed.filter.currentRanking, false);
        assert.equal(parsed.page, 15);
    });

    it("rejects values myTT does not know", () => {
        for (const query of [
            { country: "FR" },
            { gender: "x" },
            { association: "TTBW" },
            { association: "all; drop" },
            { birthFrom: "1900" },
            { birthTo: "2030" },
            { birthFrom: "2010", birthTo: "2005" },
            { birthFrom: "abc" },
            { period: "old" },
            { page: "0" },
            { page: "16" },
            { page: "1.5" }
        ]) {
            assert.equal(parseAndroRankingQuery(query, now).ok, false, JSON.stringify(query));
        }
    });
});

describe("getAndroRankingPage", () => {
    it("serves the five app pages of a chunk from one request and loads the next chunk for page 6", async () => {
        const entries = group({ size: 250, startRank: 1000, ttr: 1700 });
        const filter = { ...FILTER, association: "DE.SW.R5.20", ttrFrom: 100, ttrTo: 3000 };

        stubFetch((params) => loader(chunkOf(entries, params), 250));

        const pages = [];

        for (const page of [1, 2, 3, 4, 5]) {
            pages.push(await getAndroRankingPage(filter, page));
        }

        assert.equal(hits.length, 1);
        assert.deepEqual(
            pages.map((result) => result.value.entries[0]!.position),
            [1, 21, 41, 61, 81]
        );
        assert.ok(pages.every((result) => result.value.entries.length === 20));
        assert.equal(pages[0]!.value.pages, 13);
        assert.equal(pages[0]!.value.pageSize, 20);
        assert.equal(pages[0]!.value.total, 250);
        assert.equal(pages[0]!.value.associations.length, 18);

        const sixth = await getAndroRankingPage(filter, 6);

        assert.equal(hits.length, 2);
        assert.equal(hits[1]!.searchParams.get("page"), "2");
        assert.equal(sixth.value.entries[0]!.position, 101);

        const last = await getAndroRankingPage(filter, 13);

        assert.equal(hits.length, 3);
        assert.equal(hits[2]!.searchParams.get("page"), "3");
        assert.equal(last.value.entries.length, 10);
    });

    it("caps the page count at 15 when myTT reports 300 rows", async () => {
        const entries = group({ size: 300, startRank: 1, ttr: 1700 });
        const filter = { ...FILTER, association: "DE.SW.R5.10", ttrFrom: 100, ttrTo: 3000 };

        stubFetch((params) => loader(chunkOf(entries, params), 300));

        const { value } = await getAndroRankingPage(filter, 15);

        assert.equal(value.pages, 15);
        assert.equal(value.entries.length, 20);
        assert.equal(value.entries[19]!.position, 300);
    });
});

describe("placement window math", () => {
    it("estimates the position from the start rank and picks the chunk", () => {
        assert.equal(estimatePosition(38575, 38375), 201);
        assert.equal(chunkOfPosition(201), 3);
        assert.equal(chunkOfPosition(100), 1);
        assert.equal(chunkOfPosition(101), 2);
        assert.equal(chunkCountOf(229), 3);
        assert.equal(chunkCountOf(0), 1);
    });

    it("plans the chunks of a window, own chunk first", () => {
        assert.deepEqual(planGroupChunks(150, 229).chunks, [2]);
        assert.deepEqual(planGroupChunks(99, 229).chunks, [1, 2]);
        assert.deepEqual(planGroupChunks(102, 229).chunks, [2, 1]);
        assert.deepEqual(planGroupChunks(228, 229), { from: 225, to: 229, own: 3, chunks: [3] });
    });

    it("counts the rows missing at the edges of the group", () => {
        assert.deepEqual(neighbourShortfall({ position: 50, rows: 229, capped: false }), { above: 0, below: 0 });
        assert.deepEqual(neighbourShortfall({ position: 1, rows: 229, capped: false }), { above: 3, below: 0 });
        assert.deepEqual(neighbourShortfall({ position: 2, rows: 229, capped: false }), { above: 2, below: 0 });
        assert.deepEqual(neighbourShortfall({ position: 229, rows: 229, capped: false }), { above: 0, below: 3 });
        assert.deepEqual(neighbourShortfall({ position: 1, rows: 1, capped: false }), { above: 3, below: 3 });
    });

    it("does not ask for rows below a group cut off at 300", () => {
        assert.equal(isCappedGroup(MAX_RANKING_ROWS), true);
        assert.equal(isCappedGroup(229), false);
        assert.deepEqual(neighbourShortfall({ position: 299, rows: 300, capped: true }), { above: 0, below: 0 });
    });

    it("reads the reachable rows from total and cap", () => {
        assert.equal(reachableRows(229, 229), 229);
        assert.equal(reachableRows(500, 300), 300);
        assert.equal(reachableRows(100, 0), 100);
        assert.equal(reachableRows(100, null), 100);
    });

    it("picks the rank of the wanted ranking", () => {
        const row = { national_rank: 38575, german_sex_rank: "1700" };

        assert.equal(placementRankOf(row, "all"), 38575);
        assert.equal(placementRankOf(row, "female"), 1700);
        assert.equal(placementRankOf({}, "male"), null);
    });

    it("moves to the neighbouring chunk when the ranks point there", () => {
        assert.equal(chunkToTryNext({ ranks: [200, 250], ownRank: 190, chunk: 2, chunkCount: 3 }), 1);
        assert.equal(chunkToTryNext({ ranks: [200, 250], ownRank: 260, chunk: 2, chunkCount: 3 }), 3);
        assert.equal(chunkToTryNext({ ranks: [200, 250], ownRank: 260, chunk: 3, chunkCount: 3 }), null);
        assert.equal(chunkToTryNext({ ranks: [200, 250], ownRank: 190, chunk: 1, chunkCount: 3 }), null);
        assert.equal(chunkToTryNext({ ranks: [200, 250], ownRank: 220, chunk: 2, chunkCount: 3 }), null);
        assert.equal(chunkToTryNext({ ranks: [null], ownRank: 220, chunk: 2, chunkCount: 3 }), null);
    });

    it("cuts the window around the own position", () => {
        const rows = Array.from({ length: 10 }, (_, index) => ({ position: index + 1 }));

        assert.deepEqual(
            sliceWindow(rows, 5).map((row) => row.position),
            [2, 3, 4, 5, 6, 7, 8]
        );
        assert.deepEqual(
            sliceWindow(rows, 1).map((row) => row.position),
            [1, 2, 3, 4]
        );
        assert.deepEqual(sliceWindow(rows, 10, 1).map((row) => row.position), [9, 10]);
    });
});

describe("getAndroPlacement", () => {
    const SELF_ID = "NU990001";

    /**
     * Mock für myTT: Vereinsliste (mit `clubnr`), die Gruppe des Spielers und die Nachbargruppen. Der Spieler
     * steht in der Gruppe auf `position` und hat den entsprechenden Platz.
     */
    function mockWorld(params: {
        ttr: number;
        size: number;
        position: number;
        startRank: number;
        above?: number;
        below?: number;
        gender?: string;
    }) {
        const gender = params.gender ?? "male";
        const own = group({ size: params.size, startRank: params.startRank, ttr: params.ttr, gender });

        own[params.position - 1] = { ...own[params.position - 1]!, personId: SELF_ID, firstname: "Ich", lastname: "Selbst" };

        const aboveRows = group({
            size: params.above ?? 0,
            startRank: params.startRank - (params.above ?? 0),
            ttr: params.ttr + 1,
            firstId: 5000,
            gender
        });
        const belowRows = group({
            size: params.below ?? 0,
            startRank: params.startRank + params.size,
            ttr: params.ttr - 1,
            firstId: 7000,
            gender
        });

        stubFetch((search) => {
            if (search.has("clubnr")) {
                return loader([{ ...own[params.position - 1]!, position: 3 }], 1);
            }

            const range = search.get("ttr-range");

            if (range === `${params.ttr};${params.ttr}`) {
                return loader(chunkOf(own, search), own.length);
            }

            if (range === `${params.ttr + 1};${params.ttr + 1}`) {
                return loader(chunkOf(aboveRows, search), aboveRows.length);
            }

            if (range === `${params.ttr - 1};${params.ttr - 1}`) {
                return loader(chunkOf(belowRows, search), belowRows.length);
            }

            return loader([], 0);
        });
    }

    const input = (gender: "all" | "male" | "female", club = "100") => ({
        nuid: SELF_ID,
        organization: "TTBW",
        clubNumber: club,
        clubName: "TTV Test",
        gender
    });

    const groupRequests = () => hits.filter((hit) => !hit.searchParams.has("clubnr"));

    it("returns the rows around the player from the group of the same Q-TTR", async () => {
        mockWorld({ ttr: 1500, size: 229, position: 150, startRank: 38375 });

        const { value } = await getAndroPlacement(input("all", "101"));

        assert.equal(value.found, true);
        assert.equal(value.in_filter, true);
        assert.equal(value.rows.length, 7);
        assert.deepEqual(
            value.rows.map((row) => row.rank),
            [38521, 38522, 38523, 38524, 38525, 38526, 38527]
        );
        assert.deepEqual(
            value.rows.map((row) => row.is_self),
            [false, false, false, true, false, false, false]
        );
        assert.equal(value.rank, 38524);

        // Gruppe Abruf 1 (Startplatz) und Abruf 2 (Spieler), keine Nachbargruppe.
        assert.deepEqual(
            groupRequests().map((hit) => hit.searchParams.get("page")),
            ["1", "2"]
        );
    });

    it("takes the missing rows above from the group with Q-TTR + 1", async () => {
        mockWorld({ ttr: 1510, size: 50, position: 2, startRank: 38375, above: 30 });

        const { value } = await getAndroPlacement(input("all", "102"));

        // Position 2: eine Zeile darüber in der Gruppe, zwei aus der Gruppe darüber, drei darunter.
        assert.deepEqual(
            value.rows.map((row) => row.rank),
            [38373, 38374, 38375, 38376, 38377, 38378, 38379]
        );
        assert.equal(value.rows[3]!.is_self, true);
        assert.ok(groupRequests().length <= 3);
    });

    it("takes the missing rows below from the group with Q-TTR - 1", async () => {
        mockWorld({ ttr: 1520, size: 40, position: 40, startRank: 38375, below: 30 });

        const { value } = await getAndroPlacement(input("all", "103"));

        assert.equal(value.rows.length, 7);
        assert.equal(value.rows[3]!.is_self, true);
        assert.equal(value.rows[6]!.rank, 38375 + 40 + 2);
        assert.ok(groupRequests().length <= 3);
    });

    it("never takes more than three requests for the group and its neighbours", async () => {
        // Alleine in der Gruppe: oben und unten fehlt alles, die Nachbargruppen sind größer als ein Abruf.
        mockWorld({ ttr: 1530, size: 1, position: 1, startRank: 38375, above: 150, below: 150 });

        const { value } = await getAndroPlacement(input("all", "104"));

        assert.ok(groupRequests().length <= 3, `${groupRequests().length} requests`);
        assert.equal(value.rows.some((row) => row.is_self), true);
    });

    it("follows the gender ranking and leaves out a player of the other gender", async () => {
        mockWorld({ ttr: 1540, size: 60, position: 30, startRank: 1648, gender: "male" });

        const women = await getAndroPlacement(input("female", "105"));

        assert.equal(women.value.found, true);
        assert.equal(women.value.in_filter, false);
        assert.deepEqual(women.value.rows, []);

        const men = await getAndroPlacement(input("male", "105"));

        assert.equal(men.value.in_filter, true);
        assert.equal(men.value.rows.length, 7);
        assert.equal(groupRequests().some((hit) => hit.searchParams.get("gender") === "m"), true);
    });

    it("returns only the own row behind row 300 of the group", async () => {
        // Position 350 gibt es nicht zu sehen: myTT zeigt 300 Zeilen, der Spieler fehlt darin.
        const own = group({ size: 300, startRank: 38375, ttr: 1550 });

        stubFetch((search) => {
            if (search.has("clubnr")) {
                return loader(
                    [{ ...own[0]!, personId: SELF_ID, germanRank: 38375 + 349, germanSexRank: 38375 + 349, position: 3 }],
                    1
                );
            }

            return loader(chunkOf(own, search), 300);
        });

        const { value } = await getAndroPlacement(input("all", "106"));

        assert.equal(value.rows.length, 1);
        assert.equal(value.rows[0]!.is_self, true);
        assert.equal(value.beyond_limit, true);
        assert.ok(groupRequests().length <= 3);
    });

    it("answers found: false for an unknown player", async () => {
        stubFetch(() => loader([], 0));

        const { value } = await getAndroPlacement({ ...input("all", "107"), nuid: "NU1" });

        assert.equal(value.found, false);
        assert.deepEqual(value.rows, []);
    });
});

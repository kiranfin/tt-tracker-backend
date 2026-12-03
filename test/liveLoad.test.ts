import assert from "node:assert/strict";
import { after, before, describe, it, mock } from "node:test";

/*
 * Lasttest für Live Spiele: viele Zuschauer, simulierte 30 Minuten in 5 Sekunden Schritten. Die Uhr läuft über
 * mock.timers (nur Date), myTischtennis ist ein Fake fetch mit Zähler. Die Module werden erst nach dem Setzen
 * von Uhr und Umgebung geladen: Cache und Budget lesen die Uhr beim Anlegen, das Intervall der Warteschlange
 * steht beim Start der Konfiguration fest.
 */

const START = Date.parse("2026-12-05T18:00:00Z");
const STEP_MS = 5_000;
const DURATION_MS = 30 * 60_000;
const POLL_EVERY_MS = 30_000;
const BASE = "https://www.mytischtennis.de";

process.env.MYTT_MIN_INTERVAL_MS = "0";

mock.timers.enable({ apis: ["Date"], now: START });

const { config } = await import("../src/config.js");
const { requestContext } = await import("../src/requestContext.js");
const { getMeeting } = await import("../src/services/meeting.js");
const { readByPolicy } = await import("../src/services/read.js");
const { getRateLimitStatus } = await import("../src/upstream/rateLimiter.js");
const { fetchUpstreamText } = await import("../src/upstream/fetch.js");
const { resetRelayForTests, storeRelayResponses } = await import("../src/upstream/relay.js");
const { getDataStatus } = await import("../src/services/status.js");

type MeetingResult = Awaited<ReturnType<typeof getMeeting>>;
type RelayContext = { uploader: string; misses: Array<{ id: string; url: string }>; served: number };

const originalFetch = globalThis.fetch;
const fetchCounts = { total: 0, byPath: new Map<string, number>() };
let relayMisses = 0;

function liveBody(meetingId: string) {
    return JSON.stringify({
        data: {
            live: true,
            is_completed: false,
            scheduled: new Date(START).toISOString(),
            team_home: `Heim ${meetingId}`,
            team_guest: `Gast ${meetingId}`,
            matches_home: 3,
            matches_guest: 2,
            match: []
        }
    });
}

before(() => {
    globalThis.fetch = (async (input: unknown) => {
        const url = new URL(String(input instanceof Request ? input.url : input));

        fetchCounts.total += 1;
        fetchCounts.byPath.set(url.pathname, (fetchCounts.byPath.get(url.pathname) ?? 0) + 1);

        const meeting = /^\/api\/meeting\/([^/]+)\/live$/.exec(url.pathname);

        return new Response(meeting ? liveBody(meeting[1]!) : '{"data":[]}', {
            status: 200,
            headers: { "content-type": "application/json" }
        });
    }) as typeof fetch;
});

after(() => {
    globalThis.fetch = originalFetch;
    mock.timers.reset();
});

function fetchesFor(meetingId: string) {
    return fetchCounts.byPath.get(`/api/meeting/${meetingId}/live`) ?? 0;
}

function resetCounters() {
    fetchCounts.total = 0;
    fetchCounts.byPath.clear();
    relayMisses = 0;
    resetRelayForTests();
}

/** Zwischen den Szenarien das 30 Minuten Fenster des Budgets verstreichen lassen. */
function skipPastBudgetWindow() {
    mock.timers.tick(31 * 60_000);
}

function relayContext(relay: RelayContext) {
    return {
        requestId: "load",
        method: "GET",
        url: "/api/meetings/x/live",
        ip: "10.0.0.1",
        relay
    } as Parameters<typeof requestContext.run>[0];
}

/** Ein Abruf wie die App: bei fehlenden Antworten holt das "Handy" sie, lädt hoch und fragt erneut an. */
async function pollWithRelay(client: number, meetingId: string): Promise<MeetingResult> {
    const uploader = `ip:10.0.1.${client}`;

    for (let round = 0; round < 3; round += 1) {
        const relay: RelayContext = { uploader, misses: [], served: 0 };
        let result: MeetingResult | undefined;

        try {
            result = await requestContext.run(relayContext(relay), () => getMeeting(meetingId));
        } catch (error) {
            if ((error as { name?: string }).name !== "RelayRequiredError") {
                throw error;
            }
        }

        if (relay.misses.length === 0 && result) {
            return result;
        }

        relayMisses += relay.misses.length;

        storeRelayResponses(
            uploader,
            relay.misses.map((miss) => ({
                id: miss.id,
                status: 200,
                contentType: "application/json",
                body: liveBody(meetingId),
                finalUrl: miss.url
            }))
        );
    }

    throw new Error("relay did not settle");
}

type Client = { relay: boolean; meetingId: string };

/** Läuft die simulierte Zeit ab und lässt jeden Client alle 30 Sekunden (versetzt) abrufen. */
async function simulate(clients: Client[], onStep?: (elapsedMs: number) => Promise<void>) {
    const sources: Record<string, number> = {};

    for (let elapsed = 0; elapsed < DURATION_MS; elapsed += STEP_MS) {
        for (const [index, client] of clients.entries()) {
            // Versatz in 5 Sekunden Schritten, damit die Clients nicht gleichzeitig kommen.
            if ((elapsed - (index % 6) * STEP_MS) % POLL_EVERY_MS !== 0 || elapsed < (index % 6) * STEP_MS) {
                continue;
            }

            const result = client.relay
                ? await pollWithRelay(index, client.meetingId)
                : await getMeeting(client.meetingId);

            sources[result.meta.source as string] = (sources[result.meta.source as string] ?? 0) + 1;
        }

        await onStep?.(elapsed);

        mock.timers.tick(STEP_MS);
    }

    return sources;
}

describe("live load", () => {
    it("20 clients with a relay cost the server nothing", async () => {
        resetCounters();

        const clients = Array.from({ length: 20 }, () => ({ relay: true, meetingId: "load-relay" }));

        await simulate(clients);

        assert.equal(fetchCounts.total, 0, "the server IP is never used");
        // Pro Minute holt genau ein Handy den Stand, alle anderen lesen den Cache.
        assert.ok(relayMisses >= 25 && relayMisses <= 32, `relay misses: ${relayMisses}`);
        assert.equal(getRateLimitStatus().byKind.MEETING?.used, 0);
    });

    it("5 live meetings without a relay stay under the cap and never block other data", async () => {
        skipPastBudgetWindow();
        resetCounters();

        const meetings = ["load-a", "load-b", "load-c", "load-d", "load-e"];
        const clients = meetings.flatMap((meetingId) =>
            Array.from({ length: 8 }, () => ({ relay: false, meetingId }))
        );
        let otherChecked = false;

        const sources = await simulate(clients, async (elapsed) => {
            // Wenn die Kappung greift (Minute 20), läuft eine andere Datenart weiter durch.
            if (!otherChecked && elapsed >= 20 * 60_000) {
                otherChecked = true;

                assert.equal(getRateLimitStatus().byKind.MEETING?.used, config.budget.kindLimits.MEETING);

                const other = await readByPolicy({
                    kind: "CLUB_SCHEDULE",
                    key: "load-other-kind",
                    load: async () => {
                        await fetchUpstreamText({
                            method: "GET",
                            url: new URL(`${BASE}/api/other`),
                            path: "/api/other",
                            headers: { accept: "application/json" },
                            timeoutMs: 1000
                        });

                        return { data: { meetings: [] } } as never;
                    }
                });

                assert.equal(other.meta.source, "upstream");
            }
        });

        const limit = config.budget.kindLimits.MEETING!;
        const meetingFetches = meetings.reduce((sum, id) => sum + fetchesFor(id), 0);

        assert.ok(otherChecked);
        assert.ok(meetingFetches <= limit, `meeting fetches ${meetingFetches} > ${limit}`);
        assert.equal(getRateLimitStatus().byKind.MEETING?.used, meetingFetches);

        for (const id of meetings) {
            assert.ok(fetchesFor(id) >= 1, `${id} was loaded`);
            assert.ok(fetchesFor(id) <= 10, `${id}: ${fetchesFor(id)} fetches`);
        }

        // Nach der Kappung gibt es den letzten Stand statt eines Fehlers (simulate wirft sonst).
        assert.ok((sources.stale ?? 0) > 0, "capped meetings fall back to the last score");
        assert.ok(getRateLimitStatus().used <= config.budget.per30Min);

        const status = getDataStatus(Date.now()).kinds.MEETING!;

        assert.equal(status.serverLimit, limit);
    });

    it("a mix of relay and server clients on one meeting stays within the expected cost", async () => {
        skipPastBudgetWindow();
        resetCounters();

        // Der erste Abruf kommt vom Server (kein Eintrag), danach hält das Relay den Stand frisch.
        const clients: Client[] = [
            { relay: false, meetingId: "load-mix" },
            ...Array.from({ length: 6 }, () => ({ relay: true, meetingId: "load-mix" })),
            ...Array.from({ length: 6 }, () => ({ relay: false, meetingId: "load-mix" }))
        ];

        await simulate(clients);

        assert.ok(fetchesFor("load-mix") <= 3, `server fetches: ${fetchesFor("load-mix")}`);
        assert.ok(relayMisses <= 32, `relay misses: ${relayMisses}`);
        assert.ok(fetchesFor("load-mix") + relayMisses <= 35);
        assert.ok(fetchesFor("load-mix") <= 10, "never above what the server alone would cost");
    });

    it("without any relay one live meeting costs at most 10 fetches in 30 minutes", async () => {
        skipPastBudgetWindow();
        resetCounters();

        const clients = Array.from({ length: 20 }, () => ({ relay: false, meetingId: "load-solo" }));

        await simulate(clients);

        assert.ok(fetchesFor("load-solo") >= 9 && fetchesFor("load-solo") <= 10, `${fetchesFor("load-solo")}`);
    });
});

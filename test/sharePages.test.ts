import assert from "node:assert/strict";
import { after, before, describe, it } from "node:test";
import type { FastifyInstance } from "fastify";

let app: FastifyInstance;

const ANDROID = "Mozilla/5.0 (Linux; Android 14; SM-S921B) AppleWebKit/537.36 Chrome/126.0 Mobile Safari/537.36";
const DESKTOP = "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 Chrome/126.0 Safari/537.36";

before(async () => {
    const { default: Fastify } = await import("fastify");
    const { pageRoutes } = await import("../src/routes/pageRoutes.js");

    app = Fastify();
    await app.register(pageRoutes);
    await app.ready();
});

after(async () => {
    await app.close();
});

function get(url: string, userAgent = DESKTOP) {
    return app.inject({ method: "GET", url, headers: { "user-agent": userAgent } });
}

describe("share pages", () => {
    it("renders a player page with name, club and TTR as html", async () => {
        const response = await get("/s/p/1234567?n=Max%20Muster&c=TTV%20Beispiel&r=1543");

        assert.equal(response.statusCode, 200);
        assert.match(String(response.headers["content-type"]), /text\/html/);
        assert.match(response.body, /<h1>Max Muster<\/h1>/);
        assert.match(response.body, /TTV Beispiel/);
        assert.match(response.body, /TTR 1543/);
    });

    it("escapes everything that comes from the query", async () => {
        const response = await get(`/s/p/1?n=${encodeURIComponent('<script>alert("x")</script>')}&c=${encodeURIComponent("A&B")}`);

        assert.equal(response.statusCode, 200);
        assert.ok(!response.body.includes("<script>alert"));
        assert.match(response.body, /&lt;script&gt;alert\(&quot;x&quot;\)&lt;\/script&gt;/);
        assert.match(response.body, /A&amp;B/);
    });

    it("uses an intent link with store fallback for android", async () => {
        const response = await get("/s/m/777?h=TTC%20A&a=TSV%20B&s=9:5&l=Bezirksliga", ANDROID);

        assert.equal(response.statusCode, 200);
        assert.match(response.body, /href="intent:\/\/match\/777#Intent;scheme=tttracker;package=com\.kiranfin\.tttracker;S\.browser_fallback_url=https%3A%2F%2Fplay\.google\.com[^"]*;end"/);
        assert.match(response.body, /TTC A gegen TSV B/);
        assert.match(response.body, /Stand 9:5/);
    });

    it("uses the app scheme everywhere else", async () => {
        const response = await get("/s/c/TTBW%3A123?n=TTV%20Beispiel");

        assert.equal(response.statusCode, 200);
        assert.match(response.body, /href="tttracker:\/\/club\/TTBW%3A123"/);
        assert.ok(!response.body.includes("intent://"));
    });

    it("passes the league context of a team into the app link", async () => {
        const response = await get("/s/t/55?n=TTV%20II&l=Bezirksliga&as=TTBW&g=9&se=2026%2F27&ls=bezirksliga");

        assert.equal(response.statusCode, 200);
        assert.match(
            response.body,
            /href="tttracker:\/\/team\/55\?association=TTBW&amp;groupId=9&amp;season=2026%2F27&amp;leagueSlug=bezirksliga&amp;teamName=TTV%20II&amp;leagueTitle=Bezirksliga"/
        );
    });

    it("has open graph tags and the store button", async () => {
        const response = await get("/s/p/1?n=Max%20Muster&r=1500");

        assert.match(response.body, /<meta property="og:title" content="Max Muster \| MyTTR Tracker">/);
        assert.match(response.body, /<meta property="og:description" content="TTR 1500">/);
        assert.match(response.body, /<meta property="og:type" content="website">/);
        assert.match(response.body, /play\.google\.com\/store\/apps\/details\?id=com\.kiranfin\.tttracker/);
    });

    it("rejects broken parameters with 400", async () => {
        const tooLong = await get(`/s/p/1?n=${"x".repeat(201)}`);
        const badRating = await get("/s/p/1?n=Max&r=abc");
        const badId = await get("/s/p/%3Cscript%3E");
        const twice = await get("/s/p/1?n=a&n=b");

        for (const response of [tooLong, badRating, badId, twice]) {
            assert.equal(response.statusCode, 400);
            assert.match(String(response.headers["content-type"]), /text\/html/);
        }
    });

    it("renders a page without any data too", async () => {
        const response = await get("/s/t/1");

        assert.equal(response.statusCode, 200);
        assert.match(response.body, /<h1>Mannschaft<\/h1>/);
    });
});

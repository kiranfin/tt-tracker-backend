import assert from "node:assert/strict";
import { after, before, describe, it } from "node:test";
import type { FastifyInstance } from "fastify";
import { useTestDb } from "./db.js";

useTestDb();

let app: FastifyInstance;

const RETIRED = [
    ["PUT", "/api/me/mytt/cookie"],
    ["GET", "/api/players/NU1/ttr"],
    ["GET", "/api/players/NU1/ttr-history"],
    ["GET", "/api/players/NU1/head-to-head"],
    ["GET", "/api/players/NU1/compare/NU2"]
] as const;

before(async () => {
    process.env.TTTRACKER_DEV_USER_HEADER_ENABLED = "true";

    const { default: Fastify } = await import("fastify");
    const { playerRoutes } = await import("../src/routes/playerRoutes.js");
    const { myttSessionRoutes } = await import("../src/routes/myttSessionRoutes.js");

    app = Fastify();
    await app.register(playerRoutes);
    await app.register(myttSessionRoutes);
    await app.ready();
});

after(async () => {
    await app.close();
});

describe("retired server cookie routes", () => {
    for (const [method, url] of RETIRED) {
        it(`answers ${method} ${url} with 410`, async () => {
            const response = await app.inject({
                method,
                url,
                headers: { "x-tt-user-id": "retired-user", "content-type": "application/json" },
                ...(method === "PUT" ? { payload: { cookie: "a=1" } } : {})
            });

            assert.equal(response.statusCode, 410);
            assert.equal(response.json().error.code, "APP_UPDATE_REQUIRED");
            assert.equal(response.json().error.message, "Bitte aktualisiere die App.");
        });
    }

    it("keeps DELETE /api/me/mytt/cookie as a no-op for old app versions", async () => {
        const response = await app.inject({
            method: "DELETE",
            url: "/api/me/mytt/cookie",
            headers: { "x-tt-user-id": "retired-user" }
        });

        assert.equal(response.statusCode, 200);
        assert.deepEqual(response.json(), { ok: true });
    });

    it("reports no server session in the status", async () => {
        const response = await app.inject({
            method: "GET",
            url: "/api/me/mytt/status",
            headers: { "x-tt-user-id": "retired-user" }
        });

        assert.equal(response.statusCode, 200);
        assert.equal(response.json().ownSession, null);
    });
});

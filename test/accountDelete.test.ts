import assert from "node:assert/strict";
import { after, before, describe, it } from "node:test";
import type { FastifyInstance } from "fastify";
import { useTestDb } from "./db.js";

let app: FastifyInstance;
let authStore: typeof import("../src/authStore.js");
let sessions: typeof import("../src/services/grants.js");
let grantStore: typeof import("../src/store/grantStore.js");
let snapshotStore: typeof import("../src/store/snapshotStore.js");
let resetStore: typeof import("../src/passwordResetStore.js");
let token: typeof import("../src/authToken.js");

const getDb = useTestDb();

const SCOPES: ("ttr:read" | "ttr_history:read")[] = ["ttr:read", "ttr_history:read"];
const PASSWORD = "geheim-123456";

before(async () => {
    process.env.TTTRACKER_AUTH_SECRET = "y".repeat(40);

    authStore = await import("../src/authStore.js");
    sessions = await import("../src/services/grants.js");
    grantStore = await import("../src/store/grantStore.js");
    snapshotStore = await import("../src/store/snapshotStore.js");
    resetStore = await import("../src/passwordResetStore.js");
    token = await import("../src/authToken.js");

    const { default: Fastify } = await import("fastify");
    const { attachOptionalAppUser } = await import("../src/authRequest.js");
    const { authRoutes } = await import("../src/routes/authRoutes.js");
    const { pageRoutes } = await import("../src/routes/pageRoutes.js");

    app = Fastify();

    // Wie in server.ts: ein Token eines gelöschten Kontos wird mit 401 abgelehnt.
    app.addHook("preHandler", async (request, reply) => {
        try {
            await attachOptionalAppUser(request);
        } catch {
            return reply.code(401).send({ error: { code: "INVALID_TOKEN", message: "invalid" } });
        }
    });

    await app.register(authRoutes);
    await app.register(pageRoutes);
    await app.ready();
});

after(async () => {
    await app.close();
});

async function createUser(username: string) {
    const user = await authStore.createAppUser({ username, password: PASSWORD });

    return { user, accessToken: token.createAccessToken(user) };
}

function deleteMe(accessToken: string, password: string) {
    return app.inject({
        method: "DELETE",
        url: "/api/auth/me",
        headers: { authorization: `Bearer ${accessToken}`, "content-type": "application/json" },
        payload: { password }
    });
}

describe("account deletion", () => {
    it("removes the account with everything attached to it", async () => {
        const owner = await createUser("delete-owner");
        const friend = await createUser("delete-friend");

        // Freigabe als Besitzer und als Empfänger, dazu ein Stand und ein Reset Link.
        await sessions.createMyttGrant({ ownerUserId: owner.user.id, granteeUserId: friend.user.id, scopes: SCOPES });
        await sessions.createMyttGrant({ ownerUserId: friend.user.id, granteeUserId: owner.user.id, scopes: SCOPES });
        await snapshotStore.saveSnapshot({
            userId: owner.user.id,
            nuid: "1",
            now: Date.now(),
            ttr: { value: { ttr: 1500, error: null }, fetchedAt: Date.now() }
        });
        assert.ok(await snapshotStore.getSnapshotByUser(owner.user.id));
        await resetStore.createResetToken(owner.user.id);

        assert.equal((await grantStore.listGrantsByGrantee(friend.user.id)).length, 1);

        const response = await deleteMe(owner.accessToken, PASSWORD);

        assert.equal(response.statusCode, 200);
        assert.deepEqual(response.json(), { data: { deleted: true } });

        assert.equal((await grantStore.listGrantsByOwner(owner.user.id)).length, 0);
        assert.equal((await grantStore.listGrantsByGrantee(owner.user.id)).length, 0);
        assert.equal((await grantStore.listGrantsByGrantee(friend.user.id)).length, 0);
        assert.equal((await grantStore.listGrantsByOwner(friend.user.id)).length, 0);
        assert.equal(await snapshotStore.getSnapshotByUser(owner.user.id), null);
        assert.equal((await sessions.getMyttStatusForUser(owner.user.id)).ownSession, null);
        assert.equal(await authStore.findAppUserById(owner.user.id), null);

        // Direkt in der Datenbank: von dem Konto ist in keiner Tabelle eine Zeile übrig.
        const id = owner.user.id;
        const db = getDb();
        const left = await Promise.all([
            db.selectFrom("users").select("id").where("id", "=", id).execute(),
            db.selectFrom("mytt_snapshots").select("user_id").where("user_id", "=", id).execute(),
            db.selectFrom("password_resets").select("id").where("user_id", "=", id).execute(),
            db
                .selectFrom("mytt_grants")
                .select("id")
                .where((eb) => eb.or([eb("owner_user_id", "=", id), eb("grantee_user_id", "=", id)]))
                .execute()
        ]);

        assert.deepEqual(left.map((rows) => rows.length), [0, 0, 0, 0]);

        // Das alte Token gilt nicht mehr, der andere User bleibt.
        const me = await app.inject({
            method: "GET",
            url: "/api/auth/me",
            headers: { authorization: `Bearer ${owner.accessToken}` }
        });

        assert.equal(me.statusCode, 401);
        assert.ok(await authStore.findAppUserById(friend.user.id));
    });

    it("keeps everything when the password is wrong", async () => {
        const user = await createUser("delete-wrong-password");

        const other = await createUser("somebody-else");
        await sessions.createMyttGrant({
            ownerUserId: user.user.id,
            granteeUserId: other.user.id,
            scopes: SCOPES
        });

        const response = await deleteMe(user.accessToken, "falsches-passwort");

        assert.equal(response.statusCode, 401);
        assert.equal(response.json().error.code, "INVALID_CREDENTIALS");
        assert.ok(await authStore.findAppUserById(user.user.id));
        assert.equal((await grantStore.listGrantsByOwner(user.user.id)).length, 1);
    });

    it("requires a login", async () => {
        const response = await app.inject({
            method: "DELETE",
            url: "/api/auth/me",
            headers: { "content-type": "application/json" },
            payload: { password: PASSWORD }
        });

        assert.ok(response.statusCode >= 400 && response.statusCode < 500);
    });
});

describe("account delete page", () => {
    it("serves a public html page", async () => {
        const response = await app.inject({ method: "GET", url: "/account/delete" });

        assert.equal(response.statusCode, 200);
        assert.match(String(response.headers["content-type"]), /text\/html/);
        assert.match(response.body, /Konto löschen/);
    });
});

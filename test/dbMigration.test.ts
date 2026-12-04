import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { sql } from "kysely";

import { getDbStatus } from "../src/db/status.js";
import { isConnectionError, isForeignKeyViolation, isUniqueViolation } from "../src/db/errors.js";
import { TABLE_NAMES } from "../src/db/schema.js";
import { useTestDb } from "./db.js";

const getDb = useTestDb();

async function addUser(id: string, username = id) {
    await getDb()
        .insertInto("users")
        .values({ id, username, password_hash: "h", salt: "s" })
        .execute();
}

async function rejects(promise: Promise<unknown>) {
    try {
        await promise;
    } catch (error) {
        return error;
    }

    assert.fail("expected the statement to be rejected");
}

describe("schema ttr", () => {
    it("creates every table", async () => {
        const { rows } = await sql<{ table_name: string }>`
            SELECT table_name FROM information_schema.tables WHERE table_schema = 'ttr'
        `.execute(getDb());

        const names = rows.map((row) => row.table_name);

        for (const table of TABLE_NAMES) {
            assert.ok(names.includes(table), `table ${table}`);
        }
    });

    it("records the migration and reports it in the status", async () => {
        const status = await getDbStatus();

        assert.equal(status.ok, true);
        assert.equal(status.migration, "0001_initial");
        assert.equal(status.counts?.users, 0);
    });

    it("accepts only usernames the app accepts", async () => {
        await addUser("ok-1", "max.muster_1-x");

        for (const bad of ["a", "x".repeat(33), "Max", "max muster", "max@muster", "müller"]) {
            const error = await rejects(addUser(`bad-${bad.length}`, bad));

            assert.equal((error as { code?: string }).code, "23514", `username ${bad}`);
        }
    });

    it("keeps usernames and normalized emails unique", async () => {
        await addUser("u1", "alice");

        const sameName = await rejects(addUser("u2", "alice"));

        assert.ok(isUniqueViolation(sameName, "users_username_key"));
        assert.ok(!isUniqueViolation(sameName, "users_email_normalized_key"));

        await getDb().updateTable("users").set({ email_normalized: "a@example.org" }).where("id", "=", "u1").execute();
        await addUser("u3", "carol");

        const sameEmail = await rejects(
            getDb().updateTable("users").set({ email_normalized: "a@example.org" }).where("id", "=", "u3").execute()
        );

        assert.ok(isUniqueViolation(sameEmail, "users_email_normalized_key"));

        // Mehrere Konten ohne E-Mail sind erlaubt.
        await addUser("u4", "dave");
        await addUser("u5", "erin");
    });

    it("checks the scopes of a grant", async () => {
        await addUser("owner");
        await addUser("friend");

        const grant = (scopes: string[], granteeUserId = "friend") =>
            getDb()
                .insertInto("mytt_grants")
                .values({
                    id: `g-${Math.random()}`,
                    owner_user_id: "owner",
                    grantee_user_id: granteeUserId,
                    scopes
                })
                .execute();

        await grant(["ttr:read"]);
        await grant(["ttr:read", "ttr_history:read"]);

        assert.equal(((await rejects(grant([]))) as { code?: string }).code, "23514");
        assert.equal(((await rejects(grant(["admin:all"]))) as { code?: string }).code, "23514");
        assert.equal(((await rejects(grant(["ttr:read", "other"]))) as { code?: string }).code, "23514");
        assert.equal(((await rejects(grant(["ttr:read"], "owner"))) as { code?: string }).code, "23514");
    });

    it("refuses rows for users that do not exist", async () => {
        const error = await rejects(
            getDb()
                .insertInto("mytt_grants")
                .values({ id: "g", owner_user_id: "ghost", grantee_user_id: "ghost-2", scopes: ["ttr:read"] })
                .execute()
        );

        assert.ok(isForeignKeyViolation(error));
    });

    it("removes everything that hangs on a user in one statement", async () => {
        await addUser("gone");
        await addUser("stays");

        await getDb()
            .insertInto("mytt_grants")
            .values([
                { id: "g1", owner_user_id: "gone", grantee_user_id: "stays", scopes: ["ttr:read"] },
                { id: "g2", owner_user_id: "stays", grantee_user_id: "gone", scopes: ["ttr:read"] }
            ])
            .execute();
        await getDb()
            .insertInto("mytt_snapshots")
            .values({ user_id: "gone", nuid: "NU1", last_upload_at: new Date() })
            .execute();
        await getDb()
            .insertInto("password_resets")
            .values({ id: "r1", user_id: "gone", token_hash: "t1", expires_at: new Date(Date.now() + 1000) })
            .execute();

        await getDb().deleteFrom("users").where("id", "=", "gone").execute();

        const counts = (await getDbStatus()).counts!;

        assert.equal(counts.users, 1);
        assert.equal(counts.grants, 0);
        assert.equal(counts.snapshots, 0);
        assert.equal(counts.passwordResets, 0);
    });

    it("stores json and timestamps in the shape the stores need", async () => {
        const fetchedAt = new Date("2026-11-01T10:00:00Z");

        await getDb()
            .insertInto("meetings")
            .values({ meeting_id: "m1", data: JSON.stringify({ a: [1, 2] }), fetched_at: fetchedAt })
            .execute();

        const row = await getDb().selectFrom("meetings").selectAll().where("meeting_id", "=", "m1").executeTakeFirstOrThrow();

        assert.deepEqual(row.data, { a: [1, 2] });
        assert.equal(row.fetched_at.getTime(), fetchedAt.getTime());
    });
});

describe("error mapper", () => {
    it("recognizes connection errors", () => {
        assert.ok(isConnectionError(Object.assign(new Error("connect ECONNREFUSED 10.0.0.1:5432"), { code: "ECONNREFUSED" })));
        assert.ok(isConnectionError(Object.assign(new Error("terminating connection"), { code: "57P01" })));
        assert.ok(isConnectionError(new Error("Connection terminated unexpectedly")));
        assert.ok(isConnectionError(new Error("wrapped", { cause: Object.assign(new Error("x"), { code: "ETIMEDOUT" }) })));
        assert.ok(!isConnectionError(Object.assign(new Error("duplicate"), { code: "23505" })));
        assert.ok(!isConnectionError(new Error("something else")));
        assert.ok(!isConnectionError(null));
    });
});

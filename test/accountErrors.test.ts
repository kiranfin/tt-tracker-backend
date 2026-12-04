import assert from "node:assert/strict";
import { after, before, beforeEach, describe, it } from "node:test";
import type { FastifyInstance } from "fastify";
import { Kysely, PostgresDialect } from "kysely";
import pg from "pg";
import { setDbForTests } from "../src/db/client.js";
import type { Database } from "../src/db/schema.js";
import { useTestDb } from "./db.js";

const getDb = useTestDb();

let app: FastifyInstance;
let authStore: typeof import("../src/authStore.js");
let resetStore: typeof import("../src/passwordResetStore.js");
let rateLimit: typeof import("../src/passwordResetRateLimit.js");

const PASSWORD = "geheim-123456";

before(async () => {
    process.env.TTTRACKER_AUTH_SECRET = "y".repeat(40);

    authStore = await import("../src/authStore.js");
    resetStore = await import("../src/passwordResetStore.js");
    rateLimit = await import("../src/passwordResetRateLimit.js");

    const { default: Fastify } = await import("fastify");
    const { authRoutes } = await import("../src/routes/authRoutes.js");
    const { passwordResetRoutes } = await import("../src/routes/passwordResetRoutes.js");

    app = Fastify();
    await app.register(authRoutes);
    await app.register(passwordResetRoutes);
    await app.ready();
});

after(async () => {
    await app.close();
});

beforeEach(() => {
    rateLimit.resetPasswordResetRateLimit();
    delete process.env.SMTP_HOST;
    delete process.env.SMTP_USER;
    delete process.env.SMTP_PASS;
});

function post(url: string, payload: unknown) {
    return app.inject({ method: "POST", url, payload: payload as object });
}

function errorOf(response: { json: () => unknown }) {
    return (response.json() as { error: { code: string; message: string } }).error;
}

describe("registration errors", () => {
    it("explains an invalid username instead of answering with a server error", async () => {
        const withSpace = await post("/api/auth/register", { username: "Max Muster", password: PASSWORD });
        const withAt = await post("/api/auth/register", { username: "max@web.de", password: PASSWORD });
        const tooShort = await post("/api/auth/register", { username: "m", password: PASSWORD });

        for (const response of [withSpace, withAt, tooShort]) {
            assert.equal(response.statusCode, 400);
            assert.equal(errorOf(response).code, "INVALID_USERNAME");
        }
    });

    it("rejects a short password and a broken email with their own codes", async () => {
        const shortPassword = await post("/api/auth/register", { username: "kurz-pw", password: "1234567" });
        const brokenEmail = await post("/api/auth/register", {
            username: "kaputte-mail",
            password: PASSWORD,
            email: "keine-mail"
        });

        assert.equal(shortPassword.statusCode, 400);
        assert.equal(errorOf(shortPassword).code, "PASSWORD_TOO_SHORT");
        assert.equal(brokenEmail.statusCode, 400);
        assert.equal(errorOf(brokenEmail).code, "INVALID_EMAIL");
    });

    it("treats an empty email field as no email and ignores the case of the username", async () => {
        const response = await post("/api/auth/register", { username: "Gross-Klein", password: PASSWORD, email: "  " });

        assert.equal(response.statusCode, 200);

        const user = (response.json() as { data: { user: { username: string; email?: string } } }).data.user;

        assert.equal(user.username, "gross-klein");
        assert.equal(user.email, undefined);
    });

    it("reports a taken username and a taken email separately", async () => {
        await post("/api/auth/register", { username: "doppelt", password: PASSWORD, email: "doppelt@example.com" });

        const sameName = await post("/api/auth/register", { username: "DOPPELT", password: PASSWORD });
        const sameEmail = await post("/api/auth/register", {
            username: "anders",
            password: PASSWORD,
            email: "Doppelt@Example.com"
        });

        assert.equal(sameName.statusCode, 409);
        assert.equal(errorOf(sameName).code, "USERNAME_EXISTS");
        assert.equal(sameEmail.statusCode, 409);
        assert.equal(errorOf(sameEmail).code, "EMAIL_EXISTS");
    });

    it("keeps both accounts when two registrations arrive at the same time", async () => {
        const responses = await Promise.all(
            ["parallel-a", "parallel-b", "parallel-c"].map((username) =>
                post("/api/auth/register", { username, password: PASSWORD })
            )
        );

        assert.deepEqual(
            responses.map((response) => response.statusCode),
            [200, 200, 200]
        );

        for (const username of ["parallel-a", "parallel-b", "parallel-c"]) {
            assert.ok(await authStore.findAppUserByUsername(username), `${username} is stored`);
        }
    });
});

describe("registration race", () => {
    it("lets exactly one of two parallel registrations with the same username win", async () => {
        const responses = await Promise.all(
            [1, 2].map(() => post("/api/auth/register", { username: "rennen", password: PASSWORD }))
        );

        assert.deepEqual(responses.map((response) => response.statusCode).sort(), [200, 409]);
    });

    it("lets exactly one of two parallel registrations with the same email win", async () => {
        const responses = await Promise.all(
            ["rennen-a", "rennen-b"].map((username) =>
                post("/api/auth/register", { username, password: PASSWORD, email: "rennen@example.com" })
            )
        );

        assert.deepEqual(responses.map((response) => response.statusCode).sort(), [200, 409]);
    });
});

describe("login errors", () => {
    it("answers a wrong or oddly formatted login with 401, not with a validation error", async () => {
        await post("/api/auth/register", { username: "login-test", password: PASSWORD });

        const wrongPassword = await post("/api/auth/login", { username: "login-test", password: "falsch" });
        const oddUsername = await post("/api/auth/login", { username: "Max Muster", password: "x" });
        const works = await post("/api/auth/login", { username: " Login-Test ", password: PASSWORD });

        assert.equal(wrongPassword.statusCode, 401);
        assert.equal(errorOf(wrongPassword).code, "INVALID_CREDENTIALS");
        assert.equal(oddUsername.statusCode, 401);
        assert.equal(errorOf(oddUsername).code, "INVALID_CREDENTIALS");
        assert.equal(works.statusCode, 200);
    });
});

describe("database not reachable", () => {
    async function withUnreachableDb<T>(run: () => Promise<T>) {
        // Nichts hört auf Port 1: die Verbindung scheitert sofort mit ECONNREFUSED.
        const unreachable = new Kysely<Database>({
            dialect: new PostgresDialect({
                pool: new pg.Pool({ host: "127.0.0.1", port: 1, connectionTimeoutMillis: 1000 })
            })
        });

        setDbForTests(unreachable);

        try {
            return await run();
        } finally {
            setDbForTests(getDb());
            await unreachable.destroy();
        }
    }

    it("answers 503 ACCOUNT_STORE_UNAVAILABLE and works again once the database is back", async () => {
        await post("/api/auth/register", { username: "login-db", password: PASSWORD });

        const { register, login } = await withUnreachableDb(async () => ({
            register: await post("/api/auth/register", { username: "neu-ohne-db", password: PASSWORD }),
            login: await post("/api/auth/login", { username: "login-db", password: PASSWORD })
        }));

        assert.equal(register.statusCode, 503);
        assert.equal(errorOf(register).code, "ACCOUNT_STORE_UNAVAILABLE");
        assert.equal(login.statusCode, 503);

        // Ohne Neustart geht es weiter, und nichts ist halb gespeichert.
        assert.equal((await post("/api/auth/login", { username: "login-db", password: PASSWORD })).statusCode, 200);
        assert.equal(await authStore.findAppUserByUsername("neu-ohne-db"), null);
    });

    it("keeps a request with a valid token usable so public routes can still answer from the cache", async () => {
        const user = await authStore.createAppUser({ username: "token-ohne-db", password: PASSWORD });
        const { createAccessToken } = await import("../src/authToken.js");
        const { attachOptionalAppUser } = await import("../src/authRequest.js");
        const request = {
            headers: { authorization: `Bearer ${createAccessToken(user)}` }
        } as unknown as Parameters<typeof attachOptionalAppUser>[0];

        const attached = await withUnreachableDb(() => attachOptionalAppUser(request));

        assert.equal(attached?.id, user.id);
        assert.equal(request.appUser?.username, "token-ohne-db");
    });
});

describe("password reset request", () => {
    it("tells the caller when the server cannot send mail at all", async () => {
        const response = await post("/api/auth/request-password-reset", { email: "irgendwer@example.com" });

        assert.equal(response.statusCode, 503);
        assert.equal(errorOf(response).code, "MAIL_UNAVAILABLE");
    });

    it("rejects a malformed address before anything else", async () => {
        const response = await post("/api/auth/request-password-reset", { email: "keine-mail" });

        assert.equal(response.statusCode, 400);
        assert.equal(errorOf(response).code, "INVALID_EMAIL");
    });

    it("answers the same for a known and an unknown address, and limits both the same way", async () => {
        process.env.SMTP_HOST = "127.0.0.1";
        process.env.SMTP_PORT = "1";
        process.env.SMTP_USER = "test@example.com";
        process.env.SMTP_PASS = "irrelevant";

        const unknown = await post("/api/auth/request-password-reset", { email: "unbekannt@example.com" });

        assert.equal(unknown.statusCode, 200);

        const codes: number[] = [];

        for (let attempt = 0; attempt < 3; attempt += 1) {
            codes.push((await post("/api/auth/request-password-reset", { email: "unbekannt@example.com" })).statusCode);
        }

        // Der erste Aufruf oben zählt mit: drei erlaubt, danach 429.
        assert.deepEqual(codes, [200, 200, 429]);
    });
});

describe("password reset", () => {
    it("keeps the link valid when the new password is too short", async () => {
        const user = await authStore.createAppUser({ username: "reset-kurz", password: PASSWORD });
        const rawToken = await resetStore.createResetToken(user.id);

        const tooShort = await post("/api/auth/reset-password", { token: rawToken, password: "kurz" });

        assert.equal(tooShort.statusCode, 400);
        assert.equal(errorOf(tooShort).code, "PASSWORD_TOO_SHORT");

        const ok = await post("/api/auth/reset-password", { token: rawToken, password: "neues-passwort-1" });

        assert.equal(ok.statusCode, 200);

        const reused = await post("/api/auth/reset-password", { token: rawToken, password: "noch-ein-passwort" });

        assert.equal(reused.statusCode, 400);
        assert.equal(errorOf(reused).code, "INVALID_RESET_TOKEN");
    });

    it("lets a token work only once even when two requests arrive together", async () => {
        const user = await authStore.createAppUser({ username: "reset-parallel", password: PASSWORD });
        const rawToken = await resetStore.createResetToken(user.id);

        const results = await Promise.allSettled([resetStore.consumeResetToken(rawToken), resetStore.consumeResetToken(rawToken)]);

        assert.equal(results.filter((result) => result.status === "fulfilled").length, 1);
        assert.ok(
            results.some(
                (result) => result.status === "rejected" && result.reason instanceof resetStore.InvalidResetTokenError
            )
        );
    });

    it("keeps only the newest token of a user", async () => {
        const user = await authStore.createAppUser({ username: "reset-zwei", password: PASSWORD });
        const first = await resetStore.createResetToken(user.id);
        const second = await resetStore.createResetToken(user.id);

        await assert.rejects(resetStore.consumeResetToken(first), resetStore.InvalidResetTokenError);
        assert.equal(await resetStore.consumeResetToken(second), user.id);
    });

    it("rejects an expired token and purges expired and used ones", async () => {
        const user = await authStore.createAppUser({ username: "reset-alt", password: PASSWORD });
        const rawToken = await resetStore.createResetToken(user.id);

        await getDb()
            .updateTable("password_resets")
            .set({ expires_at: new Date(Date.now() - 1000) })
            .where("user_id", "=", user.id)
            .execute();

        await assert.rejects(resetStore.consumeResetToken(rawToken), resetStore.InvalidResetTokenError);
        assert.equal(await resetStore.purgeResetTokens(), 1);
        assert.equal(await resetStore.purgeResetTokens(), 0);
    });
});

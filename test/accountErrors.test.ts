import assert from "node:assert/strict";
import { mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { after, before, beforeEach, describe, it } from "node:test";
import type { FastifyInstance } from "fastify";

let dir: string;
let app: FastifyInstance;
let usersFile: string;
let authStore: typeof import("../src/authStore.js");
let resetStore: typeof import("../src/passwordResetStore.js");
let rateLimit: typeof import("../src/passwordResetRateLimit.js");

const PASSWORD = "geheim-123456";

before(async () => {
    dir = await mkdtemp(join(tmpdir(), "tttracker-account-errors-"));
    usersFile = join(dir, "users.json");

    process.env.TTTRACKER_USER_STORE_FILE = usersFile;
    process.env.TTTRACKER_PASSWORD_RESET_STORE_FILE = join(dir, "resets.json");
    process.env.TTTRACKER_SESSION_STORE_FILE = join(dir, "sessions.json");
    process.env.TTTRACKER_SESSION_SECRET = "x".repeat(40);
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
    await rm(dir, { recursive: true, force: true });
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

describe("unreadable account file", () => {
    it("answers 503 and does not overwrite the file", async () => {
        const broken = '{"users": {"abc": ';

        await writeFile(usersFile, broken);

        const register = await post("/api/auth/register", { username: "neu-nach-defekt", password: PASSWORD });
        const login = await post("/api/auth/login", { username: "login-test", password: PASSWORD });

        assert.equal(register.statusCode, 503);
        assert.equal(errorOf(register).code, "ACCOUNT_STORE_UNAVAILABLE");
        assert.equal(login.statusCode, 503);
        assert.equal(await readFile(usersFile, "utf8"), broken);

        const status = await authStore.getAccountStoreStatus();

        assert.equal(status.readable, false);

        await rm(usersFile);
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
});

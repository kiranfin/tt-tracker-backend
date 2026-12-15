import crypto from "node:crypto";
import type { Selectable } from "kysely";
import { getDb } from "./db/client.js";
import { guardAccountDb, isUniqueViolation } from "./db/errors.js";
import type { UsersTable } from "./db/schema.js";

export type PublicAppUser = {
    id: string;
    username: string;
    email?: string;
};

export class UsernameAlreadyExistsError extends Error {
    constructor() {
        super("Username already exists");
        this.name = "UsernameAlreadyExistsError";
    }
}

export class EmailAlreadyExistsError extends Error {
    constructor() {
        super("Email already exists");
        this.name = "EmailAlreadyExistsError";
    }
}

export class UserNotFoundError extends Error {
    constructor() {
        super("User not found");
        this.name = "UserNotFoundError";
    }
}

export class InvalidCredentialsError extends Error {
    constructor() {
        super("Invalid credentials");
        this.name = "InvalidCredentialsError";
    }
}

export class InvalidUsernameError extends Error {
    constructor(readonly reason: "length" | "characters") {
        super("Invalid username");
        this.name = "InvalidUsernameError";
    }
}

export class PasswordTooShortError extends Error {
    constructor() {
        super("Password too short");
        this.name = "PasswordTooShortError";
    }
}

export class InvalidEmailError extends Error {
    constructor() {
        super("Invalid email");
        this.name = "InvalidEmailError";
    }
}

export const MIN_PASSWORD_LENGTH = 8;

function normalizeUsername(username: string) {
    return username.trim().toLowerCase();
}

function assertValidUsername(username: string) {
    const normalized = normalizeUsername(username);

    if (normalized.length < 2 || normalized.length > 32) {
        throw new InvalidUsernameError("length");
    }

    if (!/^[a-z0-9._-]+$/.test(normalized)) {
        throw new InvalidUsernameError("characters");
    }

    return normalized;
}

function assertValidPassword(password: string) {
    if (password.length < MIN_PASSWORD_LENGTH) {
        throw new PasswordTooShortError();
    }
}

function normalizeEmail(email: string) {
    return email.trim().toLowerCase();
}

function isValidEmail(email: string) {
    return /^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email);
}

function assertValidEmail(email: string) {
    const normalized = normalizeEmail(email);

    if (!isValidEmail(normalized)) {
        throw new InvalidEmailError();
    }

    return normalized;
}

function hashPassword(password: string, salt: string) {
    return crypto.scryptSync(password, salt, 64).toString("hex");
}

function safeEqualHex(a: string, b: string) {
    const aBuffer = Buffer.from(a, "hex");
    const bBuffer = Buffer.from(b, "hex");

    if (aBuffer.length !== bBuffer.length) {
        return false;
    }

    return crypto.timingSafeEqual(aBuffer, bBuffer);
}

type UserRow = Selectable<UsersTable>;

function toPublicUser(user: Pick<UserRow, "id" | "username" | "email">): PublicAppUser {
    return {
        id: user.id,
        username: user.username,
        ...(user.email ? { email: user.email } : {})
    };
}

// Die Eindeutigkeit von Benutzername und E-Mail sichern die Unique Indizes der Datenbank, nicht ein Lock im Prozess.
function mapUniqueViolation(error: unknown): never {
    if (isUniqueViolation(error, "users_username_key")) {
        throw new UsernameAlreadyExistsError();
    }

    if (isUniqueViolation(error, "users_email_normalized_key")) {
        throw new EmailAlreadyExistsError();
    }

    throw error;
}

export async function createAppUser(params: {
    username: string;
    password: string;
    email?: string;
}): Promise<PublicAppUser> {
    const username = assertValidUsername(params.username);
    assertValidPassword(params.password);

    const email = params.email !== undefined ? assertValidEmail(params.email) : undefined;
    const salt = crypto.randomBytes(16).toString("hex");

    try {
        const user = await guardAccountDb(() =>
            getDb()
                .insertInto("users")
                .values({
                    id: crypto.randomUUID(),
                    username,
                    email: email ?? null,
                    email_normalized: email ?? null,
                    password_hash: hashPassword(params.password, salt),
                    salt
                })
                .returning(["id", "username", "email"])
                .executeTakeFirstOrThrow()
        );

        return toPublicUser(user);
    } catch (error) {
        return mapUniqueViolation(error);
    }
}

export async function verifyAppUserLogin(params: {
    username: string;
    password: string;
}): Promise<PublicAppUser> {
    const username = normalizeUsername(params.username);

    const user = await guardAccountDb(() =>
        getDb().selectFrom("users").selectAll().where("username", "=", username).executeTakeFirst()
    );

    if (!user) {
        throw new InvalidCredentialsError();
    }

    const candidateHash = hashPassword(params.password, user.salt);

    if (!safeEqualHex(candidateHash, user.password_hash)) {
        throw new InvalidCredentialsError();
    }

    return toPublicUser(user);
}

/** Ein Primärschlüssel Zugriff, läuft im preHandler bei jedem Request mit Token. */
export async function findAppUserById(userId: string): Promise<PublicAppUser | null> {
    const user = await guardAccountDb(() =>
        getDb().selectFrom("users").select(["id", "username", "email"]).where("id", "=", userId).executeTakeFirst()
    );

    return user ? toPublicUser(user) : null;
}

export async function findAppUserByUsername(usernameInput: string): Promise<PublicAppUser | null> {
    const username = normalizeUsername(usernameInput);

    const user = await guardAccountDb(() =>
        getDb().selectFrom("users").select(["id", "username", "email"]).where("username", "=", username).executeTakeFirst()
    );

    return user ? toPublicUser(user) : null;
}

export async function findAppUserByEmail(emailInput: string): Promise<PublicAppUser | null> {
    const email = normalizeEmail(emailInput);

    const user = await guardAccountDb(() =>
        getDb()
            .selectFrom("users")
            .select(["id", "username", "email"])
            .where("email_normalized", "=", email)
            .executeTakeFirst()
    );

    return user ? toPublicUser(user) : null;
}

export async function setAppUserEmail(userId: string, emailInput: string): Promise<PublicAppUser> {
    const email = assertValidEmail(emailInput);

    try {
        const user = await guardAccountDb(() =>
            getDb()
                .updateTable("users")
                .set({ email, email_normalized: email, updated_at: new Date() })
                .where("id", "=", userId)
                .returning(["id", "username", "email"])
                .executeTakeFirst()
        );

        if (!user) {
            throw new UserNotFoundError();
        }

        return toPublicUser(user);
    } catch (error) {
        return mapUniqueViolation(error);
    }
}

export async function setAppUserPassword(userId: string, newPassword: string): Promise<PublicAppUser> {
    assertValidPassword(newPassword);

    const salt = crypto.randomBytes(16).toString("hex");

    const user = await guardAccountDb(() =>
        getDb()
            .updateTable("users")
            .set({ salt, password_hash: hashPassword(newPassword, salt), updated_at: new Date() })
            .where("id", "=", userId)
            .returning(["id", "username", "email"])
            .executeTakeFirst()
    );

    if (!user) {
        throw new UserNotFoundError();
    }

    return toPublicUser(user);
}

/**
 * Löscht das Konto. Gibt false zurück, wenn es das Konto nicht gibt. Freigaben (gegebene und erhaltene),
 * geteilter Stand und Reset Token verschwinden per ON DELETE CASCADE in derselben Anweisung.
 */
export async function deleteAppUser(userId: string): Promise<boolean> {
    const result = await guardAccountDb(() =>
        getDb().deleteFrom("users").where("id", "=", userId).executeTakeFirst()
    );

    return Number(result.numDeletedRows) > 0;
}

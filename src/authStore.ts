import crypto from "node:crypto";
import { checkWritableDirectory, createLock, readJsonFile, writeJsonFile } from "./jsonStore.js";

type StoredUser = {
    id: string;
    username: string;
    email?: string;
    emailNormalized?: string;
    passwordHash: string;
    salt: string;
    createdAt: string;
    updatedAt: string;
};

type UserStoreFile = {
    users: Record<string, StoredUser>;
};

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

const USER_STORE_FILE =
    process.env.TTTRACKER_USER_STORE_FILE ?? "./data/users.json";

// Lesen, ändern, schreiben läuft hintereinander, sonst überschreiben sich zwei gleichzeitige Registrierungen.
const withStoreLock = createLock();

function nowIso() {
    return new Date().toISOString();
}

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

async function readStore(): Promise<UserStoreFile> {
    const parsed = await readJsonFile<Partial<UserStoreFile>>(USER_STORE_FILE, {});

    return {
        users: parsed.users ?? {}
    };
}

async function writeStore(store: UserStoreFile) {
    await writeJsonFile(USER_STORE_FILE, store);
}

/** Für /debug/status und den Start: kann der Server Konten speichern? */
export async function getAccountStoreStatus() {
    const directory = await checkWritableDirectory(USER_STORE_FILE);
    let readable = true;
    let readReason: string | null = null;

    try {
        await readStore();
    } catch (error) {
        readable = false;
        readReason = error instanceof Error ? error.message : String(error);
    }

    return {
        file: USER_STORE_FILE,
        writable: directory.ok,
        writeError: directory.reason,
        readable,
        readError: readReason
    };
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

function toPublicUser(user: StoredUser): PublicAppUser {
    return {
        id: user.id,
        username: user.username,
        ...(user.email ? { email: user.email } : {})
    };
}

export function createAppUser(params: {
    username: string;
    password: string;
    email?: string;
}): Promise<PublicAppUser> {
    return withStoreLock(() => createAppUserUnlocked(params));
}

async function createAppUserUnlocked(params: {
    username: string;
    password: string;
    email?: string;
}): Promise<PublicAppUser> {
    const username = assertValidUsername(params.username);
    assertValidPassword(params.password);

    const email =
        params.email !== undefined ? assertValidEmail(params.email) : undefined;

    const store = await readStore();

    const existing = Object.values(store.users).find(
        (user) => user.username === username
    );

    if (existing) {
        throw new UsernameAlreadyExistsError();
    }

    if (
        email &&
        Object.values(store.users).some(
            (user) => user.emailNormalized === email
        )
    ) {
        throw new EmailAlreadyExistsError();
    }

    const id = crypto.randomUUID();
    const salt = crypto.randomBytes(16).toString("hex");
    const now = nowIso();

    const user: StoredUser = {
        id,
        username,
        ...(email ? { email, emailNormalized: email } : {}),
        salt,
        passwordHash: hashPassword(params.password, salt),
        createdAt: now,
        updatedAt: now
    };

    store.users[id] = user;

    await writeStore(store);

    return toPublicUser(user);
}

export async function verifyAppUserLogin(params: {
    username: string;
    password: string;
}): Promise<PublicAppUser> {
    const username = normalizeUsername(params.username);
    const store = await readStore();

    const user = Object.values(store.users).find(
        (candidate) => candidate.username === username
    );

    if (!user) {
        throw new InvalidCredentialsError();
    }

    const candidateHash = hashPassword(params.password, user.salt);

    if (!safeEqualHex(candidateHash, user.passwordHash)) {
        throw new InvalidCredentialsError();
    }

    return toPublicUser(user);
}

export async function findAppUserById(
    userId: string
): Promise<PublicAppUser | null> {
    const store = await readStore();
    const user = store.users[userId];

    return user ? toPublicUser(user) : null;
}

export async function findAppUserByUsername(
    usernameInput: string
): Promise<PublicAppUser | null> {
    const username = normalizeUsername(usernameInput);
    const store = await readStore();

    const user = Object.values(store.users).find(
        (candidate) => candidate.username === username
    );

    return user ? toPublicUser(user) : null;
}

export async function findAppUserByEmail(
    emailInput: string
): Promise<PublicAppUser | null> {
    const email = normalizeEmail(emailInput);
    const store = await readStore();

    const user = Object.values(store.users).find(
        (candidate) => candidate.emailNormalized === email
    );

    return user ? toPublicUser(user) : null;
}

export function setAppUserEmail(userId: string, emailInput: string): Promise<PublicAppUser> {
    return withStoreLock(() => setAppUserEmailUnlocked(userId, emailInput));
}

async function setAppUserEmailUnlocked(
    userId: string,
    emailInput: string
): Promise<PublicAppUser> {
    const email = assertValidEmail(emailInput);
    const store = await readStore();

    const user = store.users[userId];

    if (!user) {
        throw new UserNotFoundError();
    }

    const takenByOther = Object.values(store.users).some(
        (candidate) =>
            candidate.id !== userId && candidate.emailNormalized === email
    );

    if (takenByOther) {
        throw new EmailAlreadyExistsError();
    }

    user.email = email;
    user.emailNormalized = email;
    user.updatedAt = nowIso();

    await writeStore(store);

    return toPublicUser(user);
}

export function setAppUserPassword(userId: string, newPassword: string): Promise<PublicAppUser> {
    return withStoreLock(() => setAppUserPasswordUnlocked(userId, newPassword));
}

async function setAppUserPasswordUnlocked(
    userId: string,
    newPassword: string
): Promise<PublicAppUser> {
    assertValidPassword(newPassword);

    const store = await readStore();

    const user = store.users[userId];

    if (!user) {
        throw new UserNotFoundError();
    }

    user.salt = crypto.randomBytes(16).toString("hex");
    user.passwordHash = hashPassword(newPassword, user.salt);
    user.updatedAt = nowIso();

    await writeStore(store);

    return toPublicUser(user);
}

/** Löscht das Konto. Gibt false zurück, wenn es das Konto nicht gibt. */
export function deleteAppUser(userId: string): Promise<boolean> {
    return withStoreLock(() => deleteAppUserUnlocked(userId));
}

async function deleteAppUserUnlocked(userId: string): Promise<boolean> {
    const store = await readStore();

    if (!store.users[userId]) {
        return false;
    }

    delete store.users[userId];

    await writeStore(store);

    return true;
}

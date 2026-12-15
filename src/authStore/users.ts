import crypto from "node:crypto";
import { type PublicAppUser, withStoreLock, readStore, nowIso, type StoredUser, hashPassword, writeStore, toPublicUser, safeEqualHex } from "./file.js";
import { assertValidUsername, assertValidPassword, assertValidEmail, normalizeUsername, normalizeEmail } from "./validation.js";
import { UsernameAlreadyExistsError, EmailAlreadyExistsError, InvalidCredentialsError, UserNotFoundError } from "./errors.js";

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

/** Deletes the account. Returns false if the account does not exist. */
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

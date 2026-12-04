import crypto from "node:crypto";
import { createLock, readJsonFile, writeJsonFile } from "./jsonStore.js";

type ResetTokenRecord = {
    id: string;
    userId: string;
    tokenHash: string;
    createdAt: string;
    expiresAt: string;
    usedAt: string | null;
};

type ResetStoreFile = {
    tokens: Record<string, ResetTokenRecord>;
};

export class InvalidResetTokenError extends Error {
    constructor() {
        super("Invalid or expired reset token");
        this.name = "InvalidResetTokenError";
    }
}

const RESET_STORE_FILE =
    process.env.TTTRACKER_PASSWORD_RESET_STORE_FILE ??
    "./data/password-resets.json";

const TOKEN_TTL_MS = 60 * 60 * 1000;

const withStoreLock = createLock();

function nowIso() {
    return new Date().toISOString();
}

function hashToken(rawToken: string) {
    return crypto.createHash("sha256").update(rawToken).digest("hex");
}

function isExpired(record: ResetTokenRecord, now: number) {
    return new Date(record.expiresAt).getTime() <= now;
}

async function readStore(): Promise<ResetStoreFile> {
    const parsed = await readJsonFile<Partial<ResetStoreFile>>(RESET_STORE_FILE, {});

    return {
        tokens: parsed.tokens ?? {}
    };
}

async function writeStore(store: ResetStoreFile) {
    await writeJsonFile(RESET_STORE_FILE, store);
}

function pruneExpiredAndUsed(store: ResetStoreFile, now: number) {
    for (const [id, record] of Object.entries(store.tokens)) {
        if (record.usedAt !== null || isExpired(record, now)) {
            delete store.tokens[id];
        }
    }
}

/**
 * Creates a fresh reset token for a user and invalidates any previous ones.
 * Returns the raw token (only sent to the user); only its hash is stored.
 */
export function createResetToken(userId: string): Promise<string> {
    return withStoreLock(() => createResetTokenUnlocked(userId));
}

async function createResetTokenUnlocked(userId: string): Promise<string> {
    const store = await readStore();
    const now = Date.now();

    pruneExpiredAndUsed(store, now);

    // Only one active reset per user at a time.
    for (const [id, record] of Object.entries(store.tokens)) {
        if (record.userId === userId) {
            delete store.tokens[id];
        }
    }

    const rawToken = crypto.randomBytes(32).toString("base64url");
    const record: ResetTokenRecord = {
        id: crypto.randomUUID(),
        userId,
        tokenHash: hashToken(rawToken),
        createdAt: new Date(now).toISOString(),
        expiresAt: new Date(now + TOKEN_TTL_MS).toISOString(),
        usedAt: null
    };

    store.tokens[record.id] = record;

    await writeStore(store);

    return rawToken;
}

/**
 * Validates a raw token and marks it used (one-time use). Returns the userId.
 * Throws InvalidResetTokenError if the token is unknown, expired or already used.
 */
export function consumeResetToken(rawToken: string): Promise<string> {
    return withStoreLock(() => consumeResetTokenUnlocked(rawToken));
}

async function consumeResetTokenUnlocked(rawToken: string): Promise<string> {
    const store = await readStore();
    const now = Date.now();
    const tokenHash = hashToken(rawToken);

    const record = Object.values(store.tokens).find(
        (candidate) => candidate.tokenHash === tokenHash
    );

    if (!record || record.usedAt !== null || isExpired(record, now)) {
        throw new InvalidResetTokenError();
    }

    record.usedAt = new Date(now).toISOString();

    await writeStore(store);

    return record.userId;
}

/** Removes all reset tokens of a user (used when the account is deleted). */
export function deleteResetTokensForUser(userId: string): Promise<void> {
    return withStoreLock(() => deleteResetTokensForUserUnlocked(userId));
}

async function deleteResetTokensForUserUnlocked(userId: string): Promise<void> {
    const store = await readStore();
    let changed = false;

    for (const [id, record] of Object.entries(store.tokens)) {
        if (record.userId === userId) {
            delete store.tokens[id];
            changed = true;
        }
    }

    if (changed) {
        await writeStore(store);
    }
}

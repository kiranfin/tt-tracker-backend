import crypto from "node:crypto";
import { checkWritableDirectory, createLock, readJsonFile, writeJsonFile } from "../jsonStore.js";

export type StoredUser = {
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

const USER_STORE_FILE =
    process.env.TTTRACKER_USER_STORE_FILE ?? "./data/users.json";

// Read, change and write run one after another, otherwise two simultaneous registrations overwrite each
// other.
export const withStoreLock = createLock();

export function nowIso() {
    return new Date().toISOString();
}

export async function readStore(): Promise<UserStoreFile> {
    const parsed = await readJsonFile<Partial<UserStoreFile>>(USER_STORE_FILE, {});

    return {
        users: parsed.users ?? {}
    };
}

export async function writeStore(store: UserStoreFile) {
    await writeJsonFile(USER_STORE_FILE, store);
}

/** For /debug/status and startup: can the server store accounts? */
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

export function hashPassword(password: string, salt: string) {
    return crypto.scryptSync(password, salt, 64).toString("hex");
}

export function safeEqualHex(a: string, b: string) {
    const aBuffer = Buffer.from(a, "hex");
    const bBuffer = Buffer.from(b, "hex");

    if (aBuffer.length !== bBuffer.length) {
        return false;
    }

    return crypto.timingSafeEqual(aBuffer, bBuffer);
}

export function toPublicUser(user: StoredUser): PublicAppUser {
    return {
        id: user.id,
        username: user.username,
        ...(user.email ? { email: user.email } : {})
    };
}

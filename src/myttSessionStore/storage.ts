import { mkdir, readFile, writeFile } from "node:fs/promises";
import { dirname } from "node:path";
import { importLegacyGrants, isGrantLive, listGrantsByOwner, type MyttGrant } from "../store/grantStore.js";
import { type StoreFile, type StoredMyttSession } from "./types.js";

const STORE_FILE =
    process.env.TTTRACKER_SESSION_STORE_FILE ?? "./data/mytt-sessions.json";

let writeQueue: Promise<void> = Promise.resolve();

export function nowIso() {
    return new Date().toISOString();
}

export async function readStore(): Promise<StoreFile> {
    let parsed: { sessions?: Record<string, StoredMyttSession>; grants?: Record<string, MyttGrant> };

    try {
        parsed = JSON.parse(await readFile(STORE_FILE, "utf8")) as typeof parsed;
    } catch {
        parsed = {};
    }

    const store: StoreFile = { sessions: parsed.sessions ?? {} };
    const legacy = Object.values(parsed.grants ?? {});

    if (legacy.length > 0) {
        try {
            importLegacyGrants(legacy);
        } catch {
            // Without a store the grants stay in the file until they can be imported.
            store.legacyGrants = parsed.grants;
        }
    }

    return store;
}

export async function writeStore(store: StoreFile) {
    await mkdir(dirname(STORE_FILE), { recursive: true, mode: 0o700 });

    const content = JSON.stringify(
        { sessions: store.sessions, ...(store.legacyGrants ? { grants: store.legacyGrants } : {}) },
        null,
        2
    );

    writeQueue = writeQueue.then(() => writeFile(STORE_FILE, content, { mode: 0o600 }));

    await writeQueue;
}

/**
 * The cookie only lies on the server while the owner shares. Without a live grant it is deleted: immediately
 * after the revocation, on expiry at the next access. Whoever never shared (legacy data) stays untouched.
 */
export function pruneUnsharedSession(
    store: StoreFile,
    ownerUserId: string,
    trigger: "revoked" | "expired"
) {
    if (!store.sessions[ownerUserId]) {
        return false;
    }

    const grants = listGrantsByOwner(ownerUserId);

    if (grants.some((grant) => isGrantLive(grant))) {
        return false;
    }

    if (
        trigger === "expired" &&
        !grants.some((grant) => !grant.revokedAt)
    ) {
        return false;
    }

    delete store.sessions[ownerUserId];

    return true;
}

export function pruneExpiredShares(store: StoreFile) {
    let pruned = false;

    for (const ownerUserId of Object.keys(store.sessions)) {
        if (pruneUnsharedSession(store, ownerUserId, "expired")) {
            pruned = true;
        }
    }

    return pruned;
}

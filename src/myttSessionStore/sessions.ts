import { isGrantActive, isGrantLive, listGrantsByGrantee, listGrantsByOwner, type MyttScope } from "../store/grantStore.js";
import { deleteSnapshot } from "../store/snapshotStore.js";
import { readStore, nowIso, writeStore, pruneExpiredShares } from "./storage.js";
import { encryptText, decryptText } from "./crypto.js";
import { type ResolvedMyttSession, MyttAccountRequiredError } from "./types.js";

function assertValidCookieHeader(cookie: string) {
    const trimmed = cookie.trim();

    if (!trimmed || !trimmed.includes("=")) {
        throw new Error("Ungültiger Cookie-Header.");
    }

    if (/[\r\n]/.test(trimmed)) {
        throw new Error("Ungültiger Cookie-Header.");
    }

    return trimmed;
}

export async function setMyttCookieForUser(params: {
    ownerUserId: string;
    cookie: string;
}) {
    const store = await readStore();
    const cookie = assertValidCookieHeader(params.cookie);
    const now = nowIso();

    const existing = store.sessions[params.ownerUserId];

    store.sessions[params.ownerUserId] = {
        ownerUserId: params.ownerUserId,
        encryptedCookie: encryptText(cookie),
        status: "valid",
        createdAt: existing?.createdAt ?? now,
        updatedAt: now,
        lastVerifiedAt: null
    };

    await writeStore(store);
}

export async function deleteMyttCookieForUser(ownerUserId: string) {
    const store = await readStore();

    delete store.sessions[ownerUserId];

    await writeStore(store);
}

/**
 * Removes all traces of a user from the session file: the cookie and not yet imported grants of the old file.
 * Must run before the grants in the store are deleted, because reading imports old grants into the store
 * again.
 */
export async function deleteMyttDataForUser(userId: string) {
    const store = await readStore();

    delete store.sessions[userId];

    if (store.legacyGrants) {
        for (const [id, grant] of Object.entries(store.legacyGrants)) {
            if (grant.ownerUserId === userId || grant.granteeUserId === userId) {
                delete store.legacyGrants[id];
            }
        }
    }

    await writeStore(store);
}

export async function markMyttSessionExpired(ownerUserId: string) {
    const store = await readStore();
    const session = store.sessions[ownerUserId];

    if (!session) {
        return;
    }

    session.status = "expired";
    session.updatedAt = nowIso();

    await writeStore(store);
}

export async function getMyttStatusForUser(userId: string) {
    const store = await readStore();

    if (pruneExpiredShares(store)) {
        await writeStore(store);
    }

    const ownSession = store.sessions[userId] ?? null;

    const grantsGiven = listGrantsByOwner(userId).filter((grant) => !grant.revokedAt);
    const grantsReceived = listGrantsByGrantee(userId).filter((grant) => !grant.revokedAt);

    const hasActiveGrants = grantsGiven.some((grant) => isGrantLive(grant));

    // Sharing only happens while a grant lives (also after a grant expired).
    if (!hasActiveGrants) {
        deleteSnapshot(userId);
    }

    return {
        userId,
        ownSession: ownSession
            ? {
                status: ownSession.status,
                createdAt: ownSession.createdAt,
                updatedAt: ownSession.updatedAt,
                lastVerifiedAt: ownSession.lastVerifiedAt ?? null
            }
            : null,
        grantsGiven,
        grantsReceived,
        // The app only uploads snapshots while something is being shared.
        hasActiveGrants
    };
}

export async function resolveMyttSessionForRequest(params: {
    requesterUserId: string;
    requiredScope: MyttScope;
}): Promise<ResolvedMyttSession> {
    const store = await readStore();

    if (pruneExpiredShares(store)) {
        await writeStore(store);
    }

    const ownSession = store.sessions[params.requesterUserId];

    if (ownSession?.status === "valid") {
        return {
            mode: "own",
            requesterUserId: params.requesterUserId,
            sessionOwnerUserId: params.requesterUserId,
            cookie: decryptText(ownSession.encryptedCookie)
        };
    }

    const activeGrant = listGrantsByGrantee(params.requesterUserId).find((grant) =>
        isGrantActive(grant, params.requiredScope)
    );

    if (activeGrant) {
        const ownerSession = store.sessions[activeGrant.ownerUserId];

        if (ownerSession?.status === "valid") {
            return {
                mode: "delegated",
                requesterUserId: params.requesterUserId,
                sessionOwnerUserId: activeGrant.ownerUserId,
                cookie: decryptText(ownerSession.encryptedCookie),
                grantId: activeGrant.id
            };
        }
    }

    throw new MyttAccountRequiredError();
}

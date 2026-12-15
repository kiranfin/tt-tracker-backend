import crypto from "node:crypto";
import { getGrant, insertGrant, isGrantLive, listGrantsByOwner, markGrantRevoked, type MyttGrant, type MyttScope } from "../store/grantStore.js";
import { deleteSnapshot } from "../store/snapshotStore.js";
import { nowIso, readStore, pruneUnsharedSession, writeStore } from "./storage.js";

export async function createMyttGrant(params: {
    ownerUserId: string;
    granteeUserId: string;
    scopes: MyttScope[];
    expiresAt?: string | null;
}) {
    if (params.ownerUserId === params.granteeUserId) {
        throw new Error("Du kannst dir selbst keine Session freigeben.");
    }

    const validScopes: MyttScope[] = ["ttr:read", "ttr_history:read"];

    for (const scope of params.scopes) {
        if (!validScopes.includes(scope)) {
            throw new Error(`Ungültiger Scope: ${scope}`);
        }
    }

    const id = crypto.randomUUID();
    const now = nowIso();

    const grant: MyttGrant = {
        id,
        ownerUserId: params.ownerUserId,
        granteeUserId: params.granteeUserId,
        scopes: [...new Set(params.scopes)],
        expiresAt: params.expiresAt ?? null,
        createdAt: now,
        revokedAt: null
    };

    insertGrant(grant);

    return grant;
}

export async function revokeMyttGrant(params: {
    ownerUserId: string;
    grantId: string;
}) {
    const grant = getGrant(params.grantId);

    if (!grant || grant.ownerUserId !== params.ownerUserId) {
        return false;
    }

    markGrantRevoked(grant.id, nowIso());

    const store = await readStore();

    if (pruneUnsharedSession(store, params.ownerUserId, "revoked")) {
        await writeStore(store);
    }

    // Sharing only happens while a grant lives: afterwards the snapshot also disappears from the server.
    if (!listGrantsByOwner(params.ownerUserId).some((entry) => isGrantLive(entry))) {
        deleteSnapshot(params.ownerUserId);
    }

    return true;
}

export async function listMyttGrantsForOwner(ownerUserId: string) {
    return listGrantsByOwner(ownerUserId).filter((grant) => !grant.revokedAt);
}

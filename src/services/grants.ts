import crypto from "node:crypto";

import {
    getGrant,
    insertGrant,
    isGrantLive,
    listGrantsByGrantee,
    listGrantsByOwner,
    markGrantRevoked,
    type MyttGrant,
    type MyttScope
} from "../store/grantStore.js";
import { deleteSnapshot } from "../store/snapshotStore.js";

export type { MyttGrant, MyttScope };

// Freigaben des geteilten Stands (TTR und Verlauf), die ein User anderen gibt. Den myTT Cookie hat der
// Server nicht mehr, die App holt die Daten auf dem Gerät und lädt nur den Snapshot hoch.

function nowIso() {
    return new Date().toISOString();
}

export async function getMyttStatusForUser(userId: string) {
    const grantsGiven = listGrantsByOwner(userId).filter((grant) => !grant.revokedAt);
    const grantsReceived = listGrantsByGrantee(userId).filter((grant) => !grant.revokedAt);

    return {
        userId,
        // Der Server hält keine myTT Session mehr. Das Feld bleibt, damit ältere App Versionen es lesen können.
        ownSession: null,
        grantsGiven,
        grantsReceived,
        // Die App lädt Snapshots nur hoch, wenn gerade geteilt wird.
        hasActiveGrants: grantsGiven.some((grant) => isGrantLive(grant))
    };
}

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

    const grant: MyttGrant = {
        id: crypto.randomUUID(),
        ownerUserId: params.ownerUserId,
        granteeUserId: params.granteeUserId,
        scopes: [...new Set(params.scopes)],
        expiresAt: params.expiresAt ?? null,
        createdAt: nowIso(),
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

    // Geteilt wird nur, solange eine Freigabe lebt: danach verschwindet auch der Snapshot vom Server.
    if (!listGrantsByOwner(params.ownerUserId).some((entry) => isGrantLive(entry))) {
        deleteSnapshot(params.ownerUserId);
    }

    return true;
}

export async function listMyttGrantsForOwner(ownerUserId: string) {
    return listGrantsByOwner(ownerUserId).filter((grant) => !grant.revokedAt);
}

import { type MyttGrant } from "../store/grantStore.js";

type MyttSessionStatus = "valid" | "expired";

export type StoredMyttSession = {
    ownerUserId: string;
    encryptedCookie: string;
    status: MyttSessionStatus;
    createdAt: string;
    updatedAt: string;
    lastVerifiedAt?: string | null;
};

// The grants live in the store (SQLite). Only the sessions of the old version and grants from the old file
// remain here until they are imported into the store.
export type StoreFile = {
    sessions: Record<string, StoredMyttSession>;
    legacyGrants?: Record<string, MyttGrant>;
};

export type ResolvedMyttSession = {
    mode: "own" | "delegated";
    requesterUserId: string;
    sessionOwnerUserId: string;
    cookie: string;
    grantId?: string;
};

export class MyttAccountRequiredError extends Error {
    constructor() {
        super("No myTischtennis session available for this user");
        this.name = "MyttAccountRequiredError";
    }
}

export class MyttSessionExpiredError extends Error {
    sessionOwnerUserId: string;
    delegated: boolean;

    constructor(params: { sessionOwnerUserId: string; delegated: boolean }) {
        super("myTischtennis session expired");
        this.name = "MyttSessionExpiredError";
        this.sessionOwnerUserId = params.sessionOwnerUserId;
        this.delegated = params.delegated;
    }
}

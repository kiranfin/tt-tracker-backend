import { getDb, type Db } from "../db/client.js";
import { guardDb, StoreUnavailableError } from "../db/errors.js";
import type { MyttGrantsTable } from "../db/schema.js";
import type { Selectable } from "kysely";

export { StoreUnavailableError };

export type MyttScope = "ttr:read" | "ttr_history:read";

// Zeitpunkte gehen als ISO Strings nach außen (so wie die App sie kennt), in der DB sind es timestamptz.
export type MyttGrant = {
    id: string;
    ownerUserId: string;
    granteeUserId: string;
    scopes: MyttScope[];
    expiresAt?: string | null;
    createdAt: string;
    revokedAt?: string | null;
};

function toGrant(row: Selectable<MyttGrantsTable>): MyttGrant {
    return {
        id: row.id,
        ownerUserId: row.owner_user_id,
        granteeUserId: row.grantee_user_id,
        scopes: row.scopes as MyttScope[],
        expiresAt: row.expires_at ? row.expires_at.toISOString() : null,
        createdAt: row.created_at.toISOString(),
        revokedAt: row.revoked_at ? row.revoked_at.toISOString() : null
    };
}

export function insertGrant(grant: MyttGrant, db: Db = getDb()) {
    return guardDb(async () => {
        await db
            .insertInto("mytt_grants")
            .values({
                id: grant.id,
                owner_user_id: grant.ownerUserId,
                grantee_user_id: grant.granteeUserId,
                scopes: grant.scopes,
                expires_at: grant.expiresAt ?? null,
                created_at: grant.createdAt,
                revoked_at: grant.revokedAt ?? null
            })
            .execute();
    });
}

export function getGrant(id: string, db: Db = getDb()): Promise<MyttGrant | null> {
    return guardDb(async () => {
        const row = await db.selectFrom("mytt_grants").selectAll().where("id", "=", id).executeTakeFirst();

        return row ? toGrant(row) : null;
    });
}

/** Alle Freigaben eines Besitzers, auch widerrufene. */
export function listGrantsByOwner(ownerUserId: string, db: Db = getDb()): Promise<MyttGrant[]> {
    return guardDb(async () => {
        const rows = await db
            .selectFrom("mytt_grants")
            .selectAll()
            .where("owner_user_id", "=", ownerUserId)
            .orderBy("created_at")
            .execute();

        return rows.map(toGrant);
    });
}

/** Alle Freigaben, die ein User erhalten hat, auch widerrufene. */
export function listGrantsByGrantee(granteeUserId: string, db: Db = getDb()): Promise<MyttGrant[]> {
    return guardDb(async () => {
        const rows = await db
            .selectFrom("mytt_grants")
            .selectAll()
            .where("grantee_user_id", "=", granteeUserId)
            .orderBy("created_at")
            .execute();

        return rows.map(toGrant);
    });
}

/** Löscht alle Freigaben, die ein User gegeben oder erhalten hat. Ohne Datenbank gibt es nichts zu löschen. */
export async function deleteGrantsForUser(userId: string, db: Db = getDb()): Promise<number> {
    try {
        const result = await guardDb(() =>
            db
                .deleteFrom("mytt_grants")
                .where((eb) => eb.or([eb("owner_user_id", "=", userId), eb("grantee_user_id", "=", userId)]))
                .executeTakeFirst()
        );

        return Number(result.numDeletedRows);
    } catch (error) {
        if (error instanceof StoreUnavailableError) {
            return 0;
        }

        throw error;
    }
}

export function markGrantRevoked(id: string, revokedAt: string, db: Db = getDb()) {
    return guardDb(async () => {
        await db.updateTable("mytt_grants").set({ revoked_at: revokedAt }).where("id", "=", id).execute();
    });
}

/** Freigabe, die weder widerrufen noch abgelaufen ist, unabhängig vom Scope. */
export function isGrantLive(grant: MyttGrant, now = Date.now()) {
    if (grant.revokedAt) {
        return false;
    }

    return !grant.expiresAt || new Date(grant.expiresAt).getTime() > now;
}

export function isGrantActive(grant: MyttGrant, requiredScope: MyttScope, now = Date.now()) {
    return isGrantLive(grant, now) && grant.scopes.includes(requiredScope);
}

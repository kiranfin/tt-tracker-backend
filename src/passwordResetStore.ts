import crypto from "node:crypto";
import { sql } from "kysely";

import { getDb } from "./db/client.js";
import { guardAccountDb } from "./db/errors.js";

export class InvalidResetTokenError extends Error {
    constructor() {
        super("Invalid or expired reset token");
        this.name = "InvalidResetTokenError";
    }
}

const TOKEN_TTL_MS = 60 * 60 * 1000;

function hashToken(rawToken: string) {
    return crypto.createHash("sha256").update(rawToken).digest("hex");
}

/**
 * Creates a fresh reset token for a user and invalidates any previous ones.
 * Returns the raw token (only sent to the user); only its hash is stored.
 */
export async function createResetToken(userId: string): Promise<string> {
    const rawToken = crypto.randomBytes(32).toString("base64url");
    const now = Date.now();

    await guardAccountDb(() =>
        getDb()
            .transaction()
            .execute(async (trx) => {
                // Only one active reset per user at a time.
                await trx.deleteFrom("password_resets").where("user_id", "=", userId).execute();

                await trx
                    .insertInto("password_resets")
                    .values({
                        id: crypto.randomUUID(),
                        user_id: userId,
                        token_hash: hashToken(rawToken),
                        created_at: new Date(now),
                        expires_at: new Date(now + TOKEN_TTL_MS)
                    })
                    .execute();
            })
    );

    return rawToken;
}

/**
 * Validates a raw token and marks it used (one-time use). Returns the userId.
 * Throws InvalidResetTokenError if the token is unknown, expired or already used.
 *
 * Eine einzige Anweisung: Zwei gleichzeitige Aufrufe mit demselben Token sehen nie beide "noch unbenutzt".
 */
export async function consumeResetToken(rawToken: string): Promise<string> {
    const row = await guardAccountDb(() =>
        getDb()
            .updateTable("password_resets")
            .set({ used_at: sql<Date>`now()` })
            .where("token_hash", "=", hashToken(rawToken))
            .where("used_at", "is", null)
            .where("expires_at", ">", sql<Date>`now()`)
            .returning("user_id")
            .executeTakeFirst()
    );

    if (!row) {
        throw new InvalidResetTokenError();
    }

    return row.user_id;
}

/** Removes all reset tokens of a user. */
export async function deleteResetTokensForUser(userId: string): Promise<void> {
    await guardAccountDb(() => getDb().deleteFrom("password_resets").where("user_id", "=", userId).execute());
}

/** Löscht abgelaufene und benutzte Token (täglicher Job). */
export async function purgeResetTokens(): Promise<number> {
    const result = await getDb()
        .deleteFrom("password_resets")
        .where((eb) => eb.or([eb("used_at", "is not", null), eb("expires_at", "<=", sql<Date>`now()`)]))
        .executeTakeFirst();

    return Number(result.numDeletedRows);
}

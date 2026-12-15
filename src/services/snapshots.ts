import { z } from "zod";
import { findAppUserById } from "../authStore.js";
import { PlayerTtrHistoryResponseSchema, PlayerTtrResponseSchema } from "../schemas.js";
import {
    SharedPlayerNotFoundError,
    SnapshotInvalidError,
    SnapshotNotSharingError,
    SnapshotPlayerMismatchError,
    SnapshotThrottledError,
    SnapshotTooLargeError
} from "../snapshotErrors.js";
import {
    isGrantActive,
    isGrantLive,
    listGrantsByGrantee,
    listGrantsByOwner,
    type MyttScope
} from "../store/grantStore.js";
import {
    deleteSnapshot,
    getSnapshotByUser,
    listSnapshotsByNuid,
    saveSnapshot
} from "../store/snapshotStore.js";
import { normalizeNuid } from "../utils/nuid.js";
import type { ResponseMeta } from "./read.js";
import { toTtrData, toTtrHistoryData } from "./ttrShape.js";

// Personal TTR data is only fetched from myTischtennis by the phone of the owner. The server stores it as a
// snapshot while the owner shares and delivers it only to recipients with a matching grant.

const HOUR_MS = 60 * 60 * 1000;
const DAY_MS = 24 * HOUR_MS;

/** At most once per hour and user. */
export const SNAPSHOT_MIN_INTERVAL_MS = HOUR_MS;

/** Size of the whole upload in characters. A timeline with all matches is far below. */
export const SNAPSHOT_MAX_CHARS = 600_000;

const MAX_HISTORY_EVENTS = 2000;
const MAX_AGE_MS = 30 * DAY_MS;
const CLOCK_SKEW_MS = 5 * 60 * 1000;

const NuidSchema = z
    .string()
    .trim()
    .regex(/^NU\d{1,12}$/i)
    .transform((value) => value.toUpperCase());

const PartSchema = <T extends z.ZodTypeAny>(data: T) =>
    z.object({
        // When the phone fetched the data from myTischtennis.
        fetchedAt: z.string().datetime(),
        data
    });

export const SnapshotBodySchema = z
    .object({
        nuid: NuidSchema,
        ttr: PartSchema(PlayerTtrResponseSchema).optional(),
        ttrHistory: PartSchema(PlayerTtrHistoryResponseSchema).optional(),
        // Replace the stored player ID (the user chose another player in the profile).
        replacePlayer: z.boolean().optional()
    })
    .refine((body) => body.ttr || body.ttrHistory, {
        message: "ttr oder ttrHistory ist erforderlich."
    });

export type SnapshotBody = z.infer<typeof SnapshotBodySchema>;

function hasError(value: { error?: unknown }) {
    return value.error !== null && value.error !== undefined;
}

function toTimestamp(fetchedAt: string, now: number) {
    const timestamp = Date.parse(fetchedAt);

    if (timestamp > now + CLOCK_SKEW_MS) {
        throw new SnapshotInvalidError("fetchedAt liegt in der Zukunft");
    }

    if (timestamp < now - MAX_AGE_MS) {
        throw new SnapshotInvalidError("fetchedAt ist zu alt");
    }

    return timestamp;
}

function playerIdOf(nuid: string) {
    return nuid.replace(/^NU/i, "");
}

/**
 * Stores the snapshot of the owner. Checked are schema, size, age, that recipients exist at all, the player
 * ID and the limit of one upload per hour (a new grant lifts it so the recipient does not have to wait an
 * hour).
 */
export function uploadSnapshot(userId: string, body: SnapshotBody, now = Date.now()) {
    if (JSON.stringify(body).length > SNAPSHOT_MAX_CHARS) {
        throw new SnapshotTooLargeError();
    }

    const grants = listGrantsByOwner(userId);

    if (!grants.some((grant) => isGrantLive(grant, now))) {
        throw new SnapshotNotSharingError();
    }

    if (body.ttr && hasError(body.ttr.data)) {
        throw new SnapshotInvalidError("ttr enthält einen Fehler");
    }

    if (body.ttrHistory) {
        const history = body.ttrHistory.data;

        if (hasError(history)) {
            throw new SnapshotInvalidError("ttrHistory enthält einen Fehler");
        }

        if (history.event.length > MAX_HISTORY_EVENTS) {
            throw new SnapshotTooLargeError();
        }

        // If the timeline obviously belongs to another player, it is not accepted.
        if (history.person_id && playerIdOf(normalizeNuid(history.person_id)) !== playerIdOf(body.nuid)) {
            throw new SnapshotInvalidError("person_id passt nicht zur Spieler ID");
        }
    }

    const ttrAt = body.ttr ? toTimestamp(body.ttr.fetchedAt, now) : null;
    const historyAt = body.ttrHistory ? toTimestamp(body.ttrHistory.fetchedAt, now) : null;

    const existing = getSnapshotByUser(userId);

    if (existing && existing.nuid !== body.nuid && !body.replacePlayer) {
        throw new SnapshotPlayerMismatchError(existing.nuid);
    }

    if (existing) {
        const sinceUpload = now - existing.lastUploadAt;
        const newGrant = grants.some((grant) => Date.parse(grant.createdAt) > existing.lastUploadAt);

        if (sinceUpload < SNAPSHOT_MIN_INTERVAL_MS && !newGrant) {
            throw new SnapshotThrottledError(SNAPSHOT_MIN_INTERVAL_MS - sinceUpload);
        }
    }

    saveSnapshot({
        userId,
        nuid: body.nuid,
        ttr: body.ttr && ttrAt !== null ? { value: body.ttr.data, fetchedAt: ttrAt } : undefined,
        history:
            body.ttrHistory && historyAt !== null
                ? { value: body.ttrHistory.data, fetchedAt: historyAt }
                : undefined,
        now
    });
}

/** The owner stops sharing the data without revoking grants. */
export function removeOwnSnapshot(userId: string) {
    deleteSnapshot(userId);
}

export type SharedPlayer = {
    nuid: string;
    owner: { username: string | null };
    scopes: MyttScope[];
    ttr?: ReturnType<typeof toTtrData> & { fetchedAt: string };
    history?: ReturnType<typeof toTtrHistoryData> & { fetchedAt: string };
};

/**
 * Snapshot of a player for a recipient. Only what the live grant of the owner allows is delivered: ttr:read
 * for the current TTR, ttr_history:read for the timeline. Otherwise SharedPlayerNotFoundError, without
 * revealing whether the player exists.
 */
export async function getSharedPlayer(
    requesterUserId: string,
    rawNuid: string,
    now = Date.now()
): Promise<{ value: SharedPlayer; meta: ResponseMeta }> {
    const nuid = normalizeNuid(rawNuid);
    const received = listGrantsByGrantee(requesterUserId).filter((grant) => isGrantLive(grant, now));

    for (const snapshot of listSnapshotsByNuid(nuid)) {
        if (snapshot.userId === requesterUserId) {
            continue;
        }

        const grants = received.filter((grant) => grant.ownerUserId === snapshot.userId);
        const scopes = [...new Set(grants.flatMap((grant) => grant.scopes))];
        const mayReadTtr = grants.some((grant) => isGrantActive(grant, "ttr:read", now));
        const mayReadHistory = grants.some((grant) => isGrantActive(grant, "ttr_history:read", now));

        if (!mayReadTtr && !mayReadHistory) {
            continue;
        }

        const owner = await findAppUserById(snapshot.userId);
        const value: SharedPlayer = { nuid, owner: { username: owner?.username ?? null }, scopes };
        const fetchedAt: number[] = [];

        if (mayReadTtr) {
            const raw = snapshot.ttr ?? (snapshot.history ? { ttr: (snapshot.history as { ttr?: unknown }).ttr } : null);
            const at = snapshot.ttr ? snapshot.ttrFetchedAt : snapshot.historyFetchedAt;

            if (raw && at !== null) {
                value.ttr = {
                    ...toTtrData(nuid, PlayerTtrResponseSchema.parse(raw)),
                    fetchedAt: new Date(at).toISOString()
                };
                fetchedAt.push(at);
            }
        }

        if (mayReadHistory && snapshot.history && snapshot.historyFetchedAt !== null) {
            value.history = {
                ...toTtrHistoryData(nuid, PlayerTtrHistoryResponseSchema.parse(snapshot.history)),
                fetchedAt: new Date(snapshot.historyFetchedAt).toISOString()
            };
            fetchedAt.push(snapshot.historyFetchedAt);
        }

        if (fetchedAt.length === 0) {
            continue;
        }

        return {
            value,
            meta: {
                source: "snapshot",
                origin: "device",
                // The oldest state involved.
                fetchedAt: new Date(Math.min(...fetchedAt)).toISOString()
            }
        };
    }

    throw new SharedPlayerNotFoundError();
}

import { cacheKeys } from "../cacheKeys.js";
import { getPlayerHeadToHead, getPlayerTtr, getPlayerTtrHistory } from "../mytt/player.js";
import { resolveMyttSessionForRequest, type MyttScope } from "../myttSessionStore.js";
import type { DataKind } from "../policies.js";
import { toHeadToHeadOtherUser } from "../utils/nuid.js";
import {
    buildComparison,
    buildHeadToHeadStats,
    buildPlayerSnapshot,
    buildSummary,
    errorToResponse,
    hasAuthError
} from "./compare.js";
import { readByPolicy, type ResponseMeta, type ServiceResult } from "./read.js";
import { toTtrData, toTtrHistoryData } from "./ttrShape.js";

// Personal TTR data over the myTT session of a user. This path goes away with the switch to snapshots from
// the device (phase 4), until then it runs unchanged over the server.

/** Response with an `error` field: not cached, an older good cache entry takes precedence. */
class ErrorPayload<T> extends Error {
    constructor(readonly value: T) {
        super("myTischtennis returned an error payload");
        this.name = "ErrorPayload";
    }
}

/**
 * TTR data through the cache so the last state is served when myTischtennis has an outage. Access (own or
 * shared myTT session) is checked before the cache so a hit delivers nothing to users without permission.
 */
async function readTtrData<T extends { error?: unknown }>(params: {
    requestingUserId: string;
    scope: MyttScope;
    kind: DataKind;
    key: string;
    load: () => Promise<T>;
}): Promise<ServiceResult<T>> {
    await resolveMyttSessionForRequest({
        requesterUserId: params.requestingUserId,
        requiredScope: params.scope
    });

    try {
        return await readByPolicy({
            kind: params.kind,
            key: params.key,
            load: async () => {
                const value = await params.load();

                if (value.error !== null && value.error !== undefined) {
                    throw new ErrorPayload(value);
                }

                return value;
            }
        });
    } catch (error) {
        if (error instanceof ErrorPayload) {
            return {
                value: error.value as T,
                meta: {
                    source: "upstream",
                    origin: "upstream",
                    fetchedAt: new Date().toISOString()
                }
            };
        }

        throw error;
    }
}

function readPlayerTtr(requestingUserId: string, nuid: string) {
    return readTtrData({
        requestingUserId,
        scope: "ttr:read",
        kind: "PLAYER_TTR",
        key: cacheKeys.playerTtr(nuid),
        load: () => getPlayerTtr({ requestingUserId, nuid })
    });
}

function readPlayerTtrHistory(requestingUserId: string, nuid: string) {
    return readTtrData({
        requestingUserId,
        scope: "ttr_history:read",
        kind: "PLAYER_TTR_HISTORY",
        key: cacheKeys.playerTtrHistory(nuid),
        load: () => getPlayerTtrHistory({ requestingUserId, nuid })
    });
}

export async function getPersonalTtr(requestingUserId: string, nuid: string) {
    const cached = await readPlayerTtr(requestingUserId, nuid);

    return { value: toTtrData(nuid, cached.value), meta: cached.meta };
}

export async function getPersonalTtrHistory(requestingUserId: string, nuid: string) {
    const cached = await readPlayerTtrHistory(requestingUserId, nuid);

    return { value: toTtrHistoryData(nuid, cached.value), meta: cached.meta };
}

export async function getHeadToHead(requestingUserId: string, nuid: string, otherUser: string) {
    const result = await getPlayerHeadToHead({ requestingUserId, otherUser });

    return {
        value: {
            nuid,
            otherUser,
            available: !hasAuthError(result),
            items: Array.isArray(result.data) ? result.data : [],
            error: result.error ?? null
        },
        meta: { source: "upstream" } satisfies ResponseMeta
    };
}

type HeadToHeadBlock = {
    available: boolean;
    perspective: {
        requestedLeftNuid: string;
        requestedRightNuid: string;
        upstreamOtherUser: string;
        note: string;
    };
    stats: ReturnType<typeof buildHeadToHeadStats>;
    items: unknown[];
    error: unknown;
};

/** `onWarn` reports when only the head to head block is missing (TTR and timeline stay usable). */
export async function comparePlayers(
    requestingUserId: string,
    leftNuid: string,
    rightNuid: string,
    onWarn?: (info: Record<string, unknown>, message: string) => void
) {
    const [leftTtr, rightTtr, leftHistory, rightHistory] = await Promise.all([
        readPlayerTtr(requestingUserId, leftNuid),
        readPlayerTtr(requestingUserId, rightNuid),
        readPlayerTtrHistory(requestingUserId, leftNuid),
        readPlayerTtrHistory(requestingUserId, rightNuid)
    ]);

    const left = buildPlayerSnapshot({
        nuid: leftNuid,
        ttrResult: leftTtr.value,
        historyResult: leftHistory.value
    });

    const right = buildPlayerSnapshot({
        nuid: rightNuid,
        ttrResult: rightTtr.value,
        historyResult: rightHistory.value
    });

    const comparison = buildComparison(left, right);

    const otherUser = toHeadToHeadOtherUser(rightNuid);
    let headToHead: HeadToHeadBlock;

    try {
        const headToHeadResult = await getPlayerHeadToHead({ requestingUserId, otherUser });

        const items = Array.isArray(headToHeadResult.data) ? headToHeadResult.data : [];

        headToHead = {
            available: !hasAuthError(headToHeadResult),
            perspective: {
                requestedLeftNuid: leftNuid,
                requestedRightNuid: rightNuid,
                upstreamOtherUser: otherUser,
                note:
                    "myTischtennis liefert Head-to-Head nur aus Sicht des eingeloggten myTischtennis-Users gegen other_user. Dieser Block passt also nur exakt zum Paar, wenn die erste NUID dem eingeloggten myTischtennis-User entspricht."
            },
            stats: buildHeadToHeadStats(items),
            items,
            error: headToHeadResult.error ?? null
        };
    } catch (error) {
        onWarn?.(
            { error: errorToResponse(error), leftNuid, rightNuid },
            "Player compare head-to-head unavailable"
        );

        headToHead = {
            available: false,
            perspective: {
                requestedLeftNuid: leftNuid,
                requestedRightNuid: rightNuid,
                upstreamOtherUser: otherUser,
                note:
                    "Head-to-Head konnte nicht geladen werden. TTR- und History-Vergleich bleiben trotzdem verfügbar."
            },
            stats: buildHeadToHeadStats([]),
            items: [],
            error: errorToResponse(error)
        };
    }

    return {
        value: {
            left,
            right,
            comparison,
            summary: buildSummary(left, right, comparison),
            headToHead
        },
        meta: {
            source: "upstream",
            generatedAt: new Date().toISOString()
        } satisfies ResponseMeta
    };
}

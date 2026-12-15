import {
    markLoadOrigin,
    peekUsableCached,
    readThrough,
    type ReadThroughResult
} from "../cache/index.js";
import {
    DATA_POLICIES,
    getFreshMs,
    type DataKind,
    type FreshContext,
    type Policy
} from "../policies.js";
import { getMatchWindow, type MatchWindow } from "../sources/scheduleDates.js";
import { getRequestContext } from "../requestContext.js";
import { runWithDataKind } from "../upstream/dataKind.js";
import { RelayRequiredError } from "../upstream/errors.js";
import { runInBackground } from "../upstream/priority.js";
import { getRelayState } from "../upstream/relay.js";
import { buildMeta } from "../utils/responseMeta.js";

/**
 * The `meta` object of every response: origin and age of the data, with extra fields depending on the data
 * kind.
 */
export type ResponseMeta = { source: string; [key: string]: unknown };

/** What every service returns: the data (as the route sends it as `data`) and its meta. */
export type ServiceResult<T> = { value: T; meta: ResponseMeta };

export function toServiceResult<T>(
    result: Pick<ReadThroughResult<T>, "value" | "source" | "origin" | "fetchedAt">,
    extraMeta?: Record<string, unknown>
): ServiceResult<T> {
    return { value: result.value, meta: buildMeta(result, extraMeta) };
}

/**
 * Reads a data kind through the cache. Freshness, fallback, stale-while-revalidate and priority come from the policy table, the cache key from the caller (from cacheKeys.ts).
 *
 * An expired entry is served immediately and refreshed in the background through the queue. Only a real cache miss waits for myTischtennis.
 */
export async function readByPolicy<T>(params: {
    kind: DataKind;
    key: string;
    load: () => Promise<T>;
    // Extra fields for the meta, depending on the value (e.g. the cache duration of a match report).
    extraMeta?: (value: T) => Record<string, unknown>;
    // Extra knowledge for the freshness, only evaluated when the loaded value is stored.
    freshContext?: () => FreshContext;
}): Promise<ServiceResult<T>> {
    const policy = DATA_POLICIES[params.kind] as Policy<T>;
    const kindLoad = () => runWithDataKind(params.kind, params.load);
    const isBackground = policy.priority === "background";

    // Device relay only applies to loads a user is waiting for.
    const relay = isBackground ? undefined : getRelayState();

    // Maximum age only over the relay and only for data kinds meant for it: then the phone fetches the data,
    // the server IP never pays. Without relay only the freshness from the policy applies.
    const maxAgeMs = relay && policy.refreshable === true ? getRequestContext()?.maxAgeMs : undefined;

    // Without relay the server IP pays. Then an entry may stay fresh longer (e.g. a live match 3 instead of 1
    // minute). The value for that comes from the current cache entry, even if it has already expired.
    let minFreshMs: number | undefined;

    if (!relay && policy.serverFresh) {
        const current = peekUsableCached<T>(params.key);

        minFreshMs = current === undefined ? undefined : policy.serverFresh(current, Date.now());
    }

    // Whether the load of this call ran itself (and was not attached to a foreign in-flight load).
    let ownLoadRan = false;

    const load = async () => {
        ownLoadRan = true;

        if (!relay) {
            return kindLoad();
        }

        const missesBefore = relay.misses.length;
        const servedBefore = relay.served;
        const value = await kindLoad();

        // Some loads swallow partial errors (e.g. missing club data). An incomplete value must not be cached
        // while answers from the phone are still missing.
        if (relay.misses.length > missesBefore) {
            throw new RelayRequiredError();
        }

        if (relay.served > servedBefore) {
            markLoadOrigin("relay");
        }

        return value;
    };

    const read = () =>
        readThrough({
            key: params.key,
            ttlMs: (value: T) => getFreshMs(params.kind, value, params.freshContext?.()),
            staleMaxMs: policy.staleMax,
            // With relay an expired entry should try the load right away so uploaded answers are processed
            // immediately. If one is missing, the old state comes as "stale".
            swr: relay ? false : policy.swr,
            maxAgeMs,
            minFreshMs,
            // A failure of the server IP (block, breaker, budget) does not affect the phone.
            ignoreRetryAt: relay !== undefined,
            load: isBackground ? () => runInBackground(load) : load,
            refreshLoad: () => runInBackground(kindLoad)
        });

    let result: ReadThroughResult<T>;

    try {
        result = await read();
    } catch (error) {
        // We were attached to a running load of another request (other relay context or none): its
        // RelayRequiredError does not apply to us. Load ourselves exactly once.
        if (error instanceof RelayRequiredError && !ownLoadRan) {
            result = await read();
        } else {
            throw error;
        }
    }

    return toServiceResult(result, params.extraMeta?.(result.value));
}

/**
 * Appointment window from an already cached schedule. Table and balances contain no appointments, they follow
 * the schedule of the same league or team. If that is not in the cache, the knowledge is missing (null) and
 * the data kind keeps its short default freshness.
 */
export function matchWindowFromCachedSchedule<T>(
    scheduleKey: string,
    dates: (schedule: T) => unknown[]
): MatchWindow | null {
    const schedule = peekUsableCached<T>(scheduleKey);

    return schedule ? getMatchWindow(dates(schedule), Date.now()) : null;
}

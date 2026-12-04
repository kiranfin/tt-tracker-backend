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

/** Das `meta` Objekt jeder Antwort: Herkunft und Alter der Daten, je nach Datenart mit Zusatzfeldern. */
export type ResponseMeta = { source: string; [key: string]: unknown };

/** Was jeder Service liefert: die Daten (so, wie die Route sie als `data` sendet) und ihr Meta. */
export type ServiceResult<T> = { value: T; meta: ResponseMeta };

export function toServiceResult<T>(
    result: Pick<ReadThroughResult<T>, "value" | "source" | "origin" | "fetchedAt">,
    extraMeta?: Record<string, unknown>
): ServiceResult<T> {
    return { value: result.value, meta: buildMeta(result, extraMeta) };
}

/**
 * Liest eine Datenart über den Cache. Frische, Notnagel, stale-while-revalidate und Priorität kommen
 * aus der Policy Tabelle, der Cache Key vom Aufrufer (aus cacheKeys.ts).
 *
 * Ein abgelaufener Eintrag wird sofort geliefert und im Hintergrund über die Warteschlange
 * aktualisiert. Nur ein echter Cache Miss wartet auf myTischtennis.
 */
export async function readByPolicy<T>(params: {
    kind: DataKind;
    key: string;
    load: () => Promise<T>;
    // Zusatzfelder fürs Meta, abhängig vom Wert (z.B. die Cache Dauer eines Spielberichts).
    extraMeta?: (value: T) => Record<string, unknown>;
    // Zusatzwissen für die Frische, wird erst beim Speichern des geladenen Werts ausgewertet.
    freshContext?: () => FreshContext;
}): Promise<ServiceResult<T>> {
    const policy = DATA_POLICIES[params.kind] as Policy<T>;
    const kindLoad = () => runWithDataKind(params.kind, params.load);
    const isBackground = policy.priority === "background";

    // Device Relay gilt nur für Loads, auf die ein Nutzer wartet.
    const relay = isBackground ? undefined : getRelayState();

    // Höchstalter nur über das Relay und nur für Datenarten, die dafür vorgesehen sind: dann holt das Handy
    // die Daten, die Server IP zahlt nie. Ohne Relay gilt allein die Frische aus der Policy.
    const maxAgeMs = relay && policy.refreshable === true ? getRequestContext()?.maxAgeMs : undefined;

    // Ohne Relay zahlt die Server IP. Dann darf ein Eintrag länger frisch bleiben (z.B. ein Live Spiel 3 statt 1 Minute).
    // Der Wert dafür kommt aus dem aktuellen Cache Eintrag, auch wenn der schon abgelaufen ist.
    let minFreshMs: number | undefined;

    if (!relay && policy.serverFresh) {
        const current = peekUsableCached<T>(params.key);

        minFreshMs = current === undefined ? undefined : policy.serverFresh(current, Date.now());
    }

    // Ob der Load dieses Aufrufs selbst lief (und nicht an einen fremden In-flight Load gehängt wurde).
    let ownLoadRan = false;

    const load = async () => {
        ownLoadRan = true;

        if (!relay) {
            return kindLoad();
        }

        const missesBefore = relay.misses.length;
        const servedBefore = relay.served;
        const value = await kindLoad();

        // Mancher Load schluckt Teilfehler (z.B. fehlende Vereinsdaten). Ein unvollständiger Wert
        // darf nicht gecacht werden, solange noch Antworten vom Handy fehlen.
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
            // Mit Relay soll ein abgelaufener Eintrag den Load sofort versuchen, damit hochgeladene
            // Antworten gleich verarbeitet werden. Fehlt eine, kommt der alte Stand als "stale".
            swr: relay ? false : policy.swr,
            maxAgeMs,
            minFreshMs,
            // Ein Fehlschlag der Server IP (Sperre, Breaker, Budget) betrifft das Handy nicht.
            ignoreRetryAt: relay !== undefined,
            load: isBackground ? () => runInBackground(load) : load,
            refreshLoad: () => runInBackground(kindLoad)
        });

    let result: ReadThroughResult<T>;

    try {
        result = await read();
    } catch (error) {
        // Wir hingen an einem laufenden Load eines anderen Requests (anderer Relay Kontext oder keiner):
        // dessen RelayRequiredError gilt nicht für uns. Genau einmal selbst laden.
        if (error instanceof RelayRequiredError && !ownLoadRan) {
            result = await read();
        } else {
            throw error;
        }
    }

    return toServiceResult(result, params.extraMeta?.(result.value));
}

/**
 * Terminfenster aus einem schon gecachten Spielplan. Tabelle und Bilanzen enthalten keine Termine,
 * sie richten sich nach dem Spielplan derselben Liga oder Mannschaft. Ist der nicht im Cache, fehlt
 * das Wissen (null) und die Datenart bleibt bei ihrer kurzen Standard Frische.
 */
export function matchWindowFromCachedSchedule<T>(
    scheduleKey: string,
    dates: (schedule: T) => unknown[]
): MatchWindow | null {
    const schedule = peekUsableCached<T>(scheduleKey);

    return schedule ? getMatchWindow(dates(schedule), Date.now()) : null;
}

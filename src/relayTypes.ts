// Typ-only: shared between requestContext, upstream/relay and services/relay without import cycles.

/** Request the backend describes to the app for fetching from myTischtennis. */
export type RelayRequest = {
    // Fingerprint, siehe relayFingerprint in upstream/relay.ts.
    id: string;
    method: "GET" | "POST";
    // Absolut, immer config.upstream.baseUrl + Pfad + Query.
    url: string;
    // Headers the backend would send itself, without cookie.
    headers: Record<string, string>;
    // form-encoded, only for POST.
    body?: string;
};

/** Raw response from myTischtennis that the app uploads. */
export type RelayResponse = {
    id: string;
    status: number;
    contentType: string;
    body: string;
    finalUrl: string;
    remixError?: boolean;
};

/** State of the relay for exactly one backend request. */
export type RelayContext = {
    // "user:<id>" oder "ip:<ip>"
    uploader: string;
    // In diesem Request fehlende myTT Antworten (ohne Duplikate).
    misses: RelayRequest[];
    // Requests served from the inbox.
    served: number;
};

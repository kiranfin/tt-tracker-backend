import { config } from "../config.js";
import { writeJsonLog } from "../fileLogger.js";
import { getRequestContext } from "../requestContext.js";
import type { RelayContext, RelayRequest, RelayResponse } from "../relayTypes.js";
import { RelayRequiredError } from "./errors.js";
import type { UpstreamRequest, UpstreamTextResponse } from "./fetch.js";
import { getUpstreamPriority } from "./priority.js";

/*
 * Device relay: instead of asking myTischtennis itself, the backend reports the missing request to the app.
 * The app fetches it from its own IP and uploads the raw answer. Then the load runs again and reads the
 * answer from the inbox here. Parser, schemas and validation stay unchanged, only fetchUpstreamText is
 * bypassed.
 */

const WINDOW_MS = 30 * 60 * 1000;

type StoredRelayResponse = Pick<RelayResponse, "status" | "contentType" | "body" | "finalUrl" | "remixError">;

// Ticket: the backend reported the request to this uploader. Only for that an upload is allowed.
const tickets = new Map<string, number>();
const inbox = new Map<string, { response: StoredRelayResponse; expiresAt: number }>();
const uploadsByUploader = new Map<string, number[]>();

const counters = { served: 0, misses: 0, uploadsAccepted: 0, uploadsRejected: 0, uploadsDuplicate: 0 };

function entryKey(uploader: string, id: string) {
    return `${uploader}|${id}`;
}

/** Unique identifier of a myTT request: method, path, sorted query and possibly body. */
export function relayFingerprint(request: UpstreamRequest): string {
    const query = new URLSearchParams([...request.url.searchParams.entries()].sort(([a], [b]) => a.localeCompare(b)));
    const queryText = query.toString();
    const body = request.body?.toString();

    return `${request.method} ${request.path}?${queryText}${body ? `#${body}` : ""}`;
}

function hasCookie(headers: Record<string, string>) {
    return Object.keys(headers).some((name) => name.toLowerCase() === "cookie");
}

function toRelayRequest(request: UpstreamRequest): RelayRequest {
    const headers: Record<string, string> = {};

    for (const [name, value] of Object.entries(request.headers)) {
        const lower = name.toLowerCase();

        if (lower !== "cookie" && lower !== "authorization") {
            headers[lower] = value;
        }
    }

    const body = request.body?.toString();

    return {
        id: relayFingerprint(request),
        method: request.method,
        url: request.url.toString(),
        headers,
        ...(body ? { body } : {})
    };
}

function prune(now: number) {
    for (const [key, expiresAt] of tickets) {
        if (expiresAt <= now) {
            tickets.delete(key);
        }
    }

    for (const [key, entry] of inbox) {
        if (entry.expiresAt <= now) {
            inbox.delete(key);
        }
    }

    // Oldest first (map order is insertion order).
    while (tickets.size + inbox.size > config.relay.maxEntries) {
        const source = inbox.size >= tickets.size ? inbox : tickets;
        const oldest = source.keys().next().value;

        if (oldest === undefined) {
            break;
        }

        source.delete(oldest);
    }
}

/** Relay state of the running request, only if it applies to interactive work. */
export function getRelayState(): RelayContext | undefined {
    if (!config.relay.enabled || getUpstreamPriority() !== "interactive") {
        return undefined;
    }

    return getRequestContext()?.relay;
}

export function isRelayActive(request: UpstreamRequest): boolean {
    return getRelayState() !== undefined && !hasCookie(request.headers);
}

function toSyntheticResponse(request: UpstreamRequest, stored: StoredRelayResponse): UpstreamTextResponse {
    const headers = new Headers();

    if (stored.contentType) {
        headers.set("content-type", stored.contentType);
    }

    if (stored.remixError) {
        headers.set("x-remix-error", "1");
    }

    // 204, 205 and 304 must not have a body, otherwise the Response constructor throws.
    const noBody = stored.status === 204 || stored.status === 205 || stored.status === 304;
    const response = new Response(noBody ? null : stored.body, { status: stored.status, headers });

    return {
        response,
        bodyText: noBody ? "" : stored.body,
        finalUrl: stored.finalUrl || request.url.toString()
    };
}

/**
 * Returns the uploaded answer from the inbox. If it is missing, the request remembers the ask (for the app)
 * and throws RelayRequiredError. Null means: relay does not apply here, continue normally.
 */
export function tryRelay(request: UpstreamRequest): UpstreamTextResponse | null {
    const relay = getRelayState();

    if (!relay || hasCookie(request.headers)) {
        return null;
    }

    const now = Date.now();
    const id = relayFingerprint(request);
    const key = entryKey(relay.uploader, id);

    prune(now);

    const hit = inbox.get(key);

    if (hit) {
        relay.served += 1;
        counters.served += 1;

        return toSyntheticResponse(request, hit.response);
    }

    if (!relay.misses.some((miss) => miss.id === id)) {
        relay.misses.push(toRelayRequest(request));
        counters.misses += 1;
    }

    tickets.delete(key);
    tickets.set(key, now + config.relay.inboxTtlMs);

    throw new RelayRequiredError();
}

function rejectReason(response: RelayResponse): string | null {
    if (response.status === 429) {
        return "status_429";
    }

    if (response.status < 200 || response.status > 599) {
        return "status_out_of_range";
    }

    if (Buffer.byteLength(response.body, "utf8") > config.relay.maxBodyBytes) {
        return "body_too_large";
    }

    let final: URL;
    let base: URL;

    try {
        final = new URL(response.finalUrl);
        base = new URL(config.upstream.baseUrl);
    } catch {
        return "final_url_invalid";
    }

    if (final.origin !== base.origin) {
        return "final_url_other_origin";
    }

    if (final.pathname === "/verify" || final.pathname.startsWith("/verify/")) {
        return "final_url_verify";
    }

    return null;
}

/**
 * Puts uploaded answers into the inbox. Rejected ones are skipped (not thrown). Returns the number of
 * accepted answers.
 */
export function storeRelayResponses(uploader: string, responses: RelayResponse[]): number {
    const now = Date.now();
    let accepted = 0;

    prune(now);

    for (const response of responses) {
        const key = entryKey(uploader, response.id);

        // Two requests of the same device reported the same miss, the first upload already used the ticket.
        // The answer is already in the inbox: count as accepted but overwrite nothing. Otherwise the second
        // request would fall back to the server and the server IP would pay after all.
        if (!tickets.has(key) && inbox.has(key)) {
            void writeJsonLog("mytt_relay_upload", {
                uploader,
                id: response.id,
                status: response.status,
                bytes: Buffer.byteLength(response.body, "utf8"),
                accepted: true,
                reason: "duplicate"
            });

            counters.uploadsDuplicate += 1;
            accepted += 1;
            continue;
        }

        const reason = tickets.has(key) ? rejectReason(response) : "no_ticket";

        void writeJsonLog("mytt_relay_upload", {
            uploader,
            id: response.id,
            status: response.status,
            bytes: Buffer.byteLength(response.body, "utf8"),
            accepted: reason === null,
            reason: reason ?? undefined
        });

        if (reason) {
            counters.uploadsRejected += 1;
            continue;
        }

        // A ticket is valid for exactly one upload.
        tickets.delete(key);
        inbox.delete(key);
        inbox.set(key, {
            response: {
                status: response.status,
                contentType: response.contentType,
                body: response.body,
                finalUrl: response.finalUrl,
                remixError: response.remixError
            },
            expiresAt: now + config.relay.inboxTtlMs
        });

        counters.uploadsAccepted += 1;
        accepted += 1;
    }

    prune(now);

    return accepted;
}

/** Rolling 30 minute window per uploader. Counts answers, not uploads. */
export function allowRelayUpload(uploader: string, count = 1): boolean {
    const now = Date.now();
    const windowStart = now - WINDOW_MS;
    const recent = (uploadsByUploader.get(uploader) ?? []).filter((timestamp) => timestamp > windowStart);

    if (recent.length + count > config.relay.uploadsPer30Min) {
        uploadsByUploader.set(uploader, recent);

        return false;
    }

    for (let index = 0; index < count; index += 1) {
        recent.push(now);
    }

    uploadsByUploader.set(uploader, recent);

    return true;
}

export function getRelayStatus() {
    prune(Date.now());

    return {
        enabled: config.relay.enabled,
        requireAuth: config.relay.requireAuth,
        ...counters,
        inboxEntries: inbox.size,
        tickets: tickets.size
    };
}

export function resetRelayForTests() {
    tickets.clear();
    inbox.clear();
    uploadsByUploader.clear();
    counters.served = 0;
    counters.misses = 0;
    counters.uploadsAccepted = 0;
    counters.uploadsRejected = 0;
    counters.uploadsDuplicate = 0;
}

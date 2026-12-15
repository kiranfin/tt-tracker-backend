import { z } from "zod";
import { config } from "../config.js";
import { getRequestContext } from "../requestContext.js";
import type { RelayRequest } from "../relayTypes.js";
import { RelayThrottledError } from "../upstream/errors.js";
import { allowRelayUpload, getRelayStatus, storeRelayResponses } from "../upstream/relay.js";

export { getRelayStatus };

/** Upload from the app: raw answers from myTischtennis to requests the backend announced before. */
export const RelayUploadSchema = z.object({
    responses: z
        .array(
            z.object({
                id: z.string().min(1).max(2000),
                status: z.number().int(),
                contentType: z.string().max(200),
                // Characters instead of bytes as a rough limit, the exact check (bytes) is done by
                // storeRelayResponses.
                body: z.string().max(config.relay.maxBodyBytes),
                finalUrl: z.string().max(2000),
                remixError: z.boolean().optional()
            })
        )
        .min(1)
        .max(config.relay.maxResponsesPerUpload)
});

export type RelayUploadBody = z.infer<typeof RelayUploadSchema>;

/** "user:<id>" for logged-in users, otherwise "ip:<ip>". Same rule for fetch and upload. */
export function buildRelayUploader(userId: string | null | undefined, ip: string): string {
    return userId ? `user:${userId}` : `ip:${ip}`;
}

export function acceptRelayUpload(uploader: string, body: unknown): { accepted: number } {
    const upload = RelayUploadSchema.parse(body);

    if (!allowRelayUpload(uploader, upload.responses.length)) {
        throw new RelayThrottledError();
    }

    return { accepted: storeRelayResponses(uploader, upload.responses) };
}

/** Appends the missing myTT requests to an object response. Everything else stays unchanged. */
export function attachRelayRequests(payload: unknown, misses: RelayRequest[]): unknown {
    if (misses.length === 0 || typeof payload !== "object" || payload === null || Array.isArray(payload)) {
        return payload;
    }

    return { ...(payload as Record<string, unknown>), relay: { requests: misses } };
}

/**
 * Are answers from the phone still missing for this request? Then the response is incomplete (no 304, no
 * cache).
 */
export function hasOpenRelayRequests(): boolean {
    return (getRequestContext()?.relay?.misses.length ?? 0) > 0;
}

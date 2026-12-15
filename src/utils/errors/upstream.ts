import type { FastifyReply } from "fastify";
import { LocalRateLimitError, RelayRequiredError, RelayThrottledError, UpstreamChallengeError, UpstreamDisabledError, UpstreamError, UpstreamFormatError, UpstreamRateLimitError } from "../../upstream/errors.js";

const UPSTREAM_UNAVAILABLE_MESSAGE =
    "myTischtennis hat gerade eine Störung und liefert diese Daten nicht. Bitte später erneut versuchen.";

const UPSTREAM_BLOCKED_MESSAGE =
    "myTischtennis sperrt den Zugriff des Servers gerade (Verifizierung). Es werden vorerst nur gespeicherte Daten geliefert.";

/** A changed myTischtennis data format is no client mistake, so this runs before the Zod mapping. */
export function mapFormatChange(error: unknown, reply: FastifyReply): FastifyReply | null {
    if (error instanceof UpstreamFormatError) {
        return reply.code(502).send({
            error: {
                code: "UPSTREAM_FORMAT_CHANGED",
                message:
                    "myTischtennis hat das Datenformat geändert. Daten können gerade nicht gelesen werden."
            }
        });
    }

    return null;
}

/** Device relay, challenge, rate limit and upstream failures. */
export function mapUpstreamError(error: unknown, reply: FastifyReply): FastifyReply | null {
    // Device relay: the app should fetch the data from myTischtennis. The preSerialization hook appends the
    // requests.
    if (error instanceof RelayRequiredError) {
        return reply.code(409).send({
            error: {
                code: "RELAY_REQUIRED",
                message: "Diese Daten müssen vom Gerät bei myTischtennis abgerufen werden."
            }
        });
    }

    if (error instanceof RelayThrottledError) {
        return reply.code(429).send({
            error: {
                code: "RELAY_THROTTLED",
                message: "Zu viele Uploads von diesem Gerät."
            }
        });
    }

    // Challenge: myTischtennis redirected the server IP to /verify, no rate limit.
    if (
        error instanceof UpstreamChallengeError ||
        (error instanceof LocalRateLimitError && error.reason === "upstream_challenge")
    ) {
        const retryAfterSeconds =
            error instanceof LocalRateLimitError ? Math.ceil(error.retryAfterMs / 1000) : undefined;

        if (retryAfterSeconds !== undefined) {
            reply.header("Retry-After", String(retryAfterSeconds));
        }

        return reply.code(503).send({
            error: {
                code: "UPSTREAM_BLOCKED",
                message: UPSTREAM_BLOCKED_MESSAGE,
                ...(retryAfterSeconds !== undefined ? { retryAfterSeconds } : {})
            }
        });
    }

    if (error instanceof LocalRateLimitError && error.reason === "upstream_unavailable") {
        const retryAfterSeconds = Math.ceil(error.retryAfterMs / 1000);

        reply.header("Retry-After", String(retryAfterSeconds));

        return reply.code(503).send({
            error: {
                code: "UPSTREAM_UNAVAILABLE",
                message: UPSTREAM_UNAVAILABLE_MESSAGE,
                retryAfterSeconds
            }
        });
    }

    if (error instanceof LocalRateLimitError) {
        const retryAfterSeconds = Math.ceil(error.retryAfterMs / 1000);
        const retryAfterMinutes = Math.ceil(retryAfterSeconds / 60);
        const retryAt = new Date(Date.now() + error.retryAfterMs).toISOString();

        reply.header("Retry-After", String(retryAfterSeconds));

        // Breaker open: myTischtennis itself throttled, not the own backend.
        const message =
            error.reason === "breaker_open"
                ? "myTischtennis ist gerade rate-limited. Bitte später erneut versuchen."
                : error.reason === "kind_budget_exhausted"
                  ? "Live Stände sind gerade gedrosselt. Bitte in Kürze erneut versuchen."
                  : retryAfterMinutes <= 1
                    ? "Das eigene Backend hat das gesetzte Anfrage-Limit erreicht. Bitte in etwa 1 Minute erneut versuchen."
                    : `Das eigene Backend hat das gesetzte Anfrage-Limit erreicht. Bitte in etwa ${retryAfterMinutes} Minuten erneut versuchen.`;

        return reply.code(429).send({
            error: {
                code: "RATE_LIMITED",
                message,
                retryAfterSeconds,
                retryAfterMinutes,
                retryAt,
                // With a capped data kind the app pauses only that one, not all fetches.
                reason: error.reason
            }
        });
    }

    if (error instanceof UpstreamRateLimitError) {
        return reply.code(429).send({
            error: {
                code: "RATE_LIMITED",
                message:
                    "myTischtennis ist gerade rate-limited. Bitte später erneut versuchen."
            }
        });
    }

    if (error instanceof UpstreamDisabledError) {
        return reply.code(503).send({
            error: {
                code: "UPSTREAM_DISABLED",
                message: "Externe Datenquelle ist aktuell deaktiviert."
            }
        });
    }

    // Timeout, network or outage at myTischtennis (5xx, database gone).
    if (error instanceof UpstreamError && (error.status === undefined || error.status >= 500)) {
        return reply.code(503).send({
            error: {
                code: "UPSTREAM_UNAVAILABLE",
                message: UPSTREAM_UNAVAILABLE_MESSAGE,
                details: error.message
            }
        });
    }

    if (error instanceof UpstreamError) {
        return reply.code(502).send({
            error: {
                code: "UPSTREAM_ERROR",
                message: error.message
            }
        });
    }

    return null;
}

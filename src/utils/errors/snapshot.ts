import type { FastifyReply } from "fastify";
import { SharedPlayerNotFoundError, SnapshotInvalidError, SnapshotNotSharingError, SnapshotPlayerMismatchError, SnapshotThrottledError, SnapshotTooLargeError } from "../../snapshotErrors.js";
import { StoreUnavailableError } from "../../store/grantStore.js";

/** Rating snapshot upload errors and the unavailable store. */
export function mapSnapshotError(error: unknown, reply: FastifyReply): FastifyReply | null {
    if (error instanceof SnapshotThrottledError) {
        const retryAfterSeconds = Math.ceil(error.retryAfterMs / 1000);

        reply.header("Retry-After", String(retryAfterSeconds));

        return reply.code(429).send({
            error: {
                code: "SNAPSHOT_THROTTLED",
                message: "Es wurde gerade erst ein Snapshot hochgeladen.",
                retryAfterSeconds
            }
        });
    }

    if (error instanceof SnapshotNotSharingError) {
        return reply.code(409).send({
            error: {
                code: "NOT_SHARING",
                message: "Es gibt keine aktive Freigabe, deshalb wird nichts gespeichert."
            }
        });
    }

    if (error instanceof SnapshotPlayerMismatchError) {
        return reply.code(409).send({
            error: {
                code: "PLAYER_MISMATCH",
                message: "Der Snapshot gehört zu einem anderen Spieler als dem hinterlegten.",
                registeredNuid: error.registeredNuid
            }
        });
    }

    if (error instanceof SnapshotInvalidError) {
        return reply.code(400).send({
            error: {
                code: "INVALID_SNAPSHOT",
                message: "Der Snapshot ist ungültig.",
                details: error.reason
            }
        });
    }

    if (error instanceof SnapshotTooLargeError) {
        return reply.code(413).send({
            error: {
                code: "SNAPSHOT_TOO_LARGE",
                message: "Der Snapshot ist zu groß."
            }
        });
    }

    if (error instanceof SharedPlayerNotFoundError) {
        return reply.code(404).send({
            error: {
                code: "NOT_SHARED",
                message: "Für diesen Spieler wurde nichts mit dir geteilt."
            }
        });
    }

    if (error instanceof StoreUnavailableError) {
        return reply.code(503).send({
            error: {
                code: "STORE_UNAVAILABLE",
                message: "Die Ablage ist gerade nicht verfügbar."
            }
        });
    }

    return null;
}

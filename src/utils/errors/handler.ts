import type { FastifyReply } from "fastify";
import { mapFormatChange, mapUpstreamError } from "./upstream.js";
import { mapInputAndAccountError } from "./account.js";
import { mapSnapshotError } from "./snapshot.js";

/** 400 with the uniform error format. */
export function sendInvalidInput(reply: FastifyReply, message: string) {
    return reply.code(400).send({
        error: {
            code: "INVALID_INPUT",
            message
        }
    });
}

export function handleApiError(error: unknown, reply: FastifyReply) {
    // The order matters: the first matching group decides the response.
    return (
        mapFormatChange(error, reply) ??
        mapInputAndAccountError(error, reply) ??
        mapSnapshotError(error, reply) ??
        mapUpstreamError(error, reply) ??
        reply.code(500).send({
            error: {
                code: "INTERNAL_ERROR",
                message: "Unerwarteter Serverfehler."
            }
        })
    );
}

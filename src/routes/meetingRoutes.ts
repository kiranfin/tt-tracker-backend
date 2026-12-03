import type { FastifyInstance, FastifyReply, FastifyRequest } from "fastify";
import { getMeeting, getMeetingScore, meetingEtag } from "../services/meeting.js";
import { hasOpenRelayRequests } from "../services/relay.js";
import { handleApiError, sendInvalidInput } from "../utils/errors.js";

type MeetingResult = { value: unknown; meta: { source: string; [key: string]: unknown } };

function readMeetingId(request: FastifyRequest) {
    const params = request.params as {
        meetingId?: string;
    };

    return params.meetingId?.trim() ?? "";
}

/**
 * Antwort mit ETag über die Daten. Passt `If-None-Match`, kommt ein 304 ohne Body. Die Meta Angaben, mit denen
 * die App den nächsten Abruf plant, stehen dann in Headern. Fehlen noch Antworten vom Handy (Device Relay),
 * ist die Antwort unvollständig und wird nie mit 304 beantwortet.
 */
function sendWithEtag(request: FastifyRequest, reply: FastifyReply, result: MeetingResult) {
    const { value, meta } = result;

    if (hasOpenRelayRequests()) {
        return { data: value, meta };
    }

    const etag = meetingEtag(value);

    reply.header("ETag", etag);

    if (request.headers["if-none-match"] === etag) {
        reply.header("x-tt-source", meta.source);

        if (typeof meta.fetchedAt === "string") {
            reply.header("x-tt-fetched-at", meta.fetchedAt);
        }

        if (typeof meta.cacheTtlMs === "number") {
            reply.header("x-tt-cache-ttl-ms", String(meta.cacheTtlMs));
        }

        return reply.code(304).send();
    }

    return { data: value, meta };
}

export async function meetingRoutes(app: FastifyInstance) {
    app.get("/api/meetings/:meetingId/live", async (request, reply) => {
        const meetingId = readMeetingId(request);

        if (!meetingId) {
            return sendInvalidInput(reply, "meetingId ist erforderlich.");
        }

        try {
            return sendWithEtag(request, reply, await getMeeting(meetingId));
        } catch (error) {
            request.log.error(error);
            return handleApiError(error, reply);
        }
    });

    // Schlanker Spielstand (gleicher Cache Eintrag wie /live) für Listen und Benachrichtigungen.
    app.get("/api/meetings/:meetingId/score", async (request, reply) => {
        const meetingId = readMeetingId(request);

        if (!meetingId) {
            return sendInvalidInput(reply, "meetingId ist erforderlich.");
        }

        try {
            return sendWithEtag(request, reply, await getMeetingScore(meetingId));
        } catch (error) {
            request.log.error(error);
            return handleApiError(error, reply);
        }
    });
}

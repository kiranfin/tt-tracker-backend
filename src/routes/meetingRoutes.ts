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
 * Response with an ETag over the data. If `If-None-Match` matches, a 304 without body is returned. The meta
 * values the app uses to plan the next fetch are then in headers. If answers from the phone (device relay)
 * are still missing, the response is incomplete and is never answered with 304.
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

    // Slim score (same cache entry as /live) for lists and notifications.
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

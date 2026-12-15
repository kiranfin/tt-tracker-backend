import type { FastifyInstance, FastifyReply } from "fastify";
import { config } from "../config.js";
import { getPlayerTtrEstimate } from "../services/estimate.js";
import { getPublicPlayerRating } from "../services/rating.js";
import { AppUpdateRequiredError, handleApiError, sendInvalidInput } from "../utils/errors.js";
import { normalizeNuid } from "../utils/nuid.js";

function isValidNuid(nuid: string) {
    return nuid.length >= 3;
}

type PublicPlayerQuery = {
    organization?: string;
    clubNumber?: string;
    clubName?: string;
    name?: string;
};

/**
 * Inputs of the public player routes (rating, ttr-estimate): club via organization and clubNumber or, if
 * missing, via the name of the player. Answers errors itself.
 */
function parsePublicPlayerRequest(
    rawNuid: string,
    query: PublicPlayerQuery,
    reply: FastifyReply
) {
    const nuid = normalizeNuid(rawNuid);
    const organization = query.organization?.trim().toUpperCase() ?? "";
    const clubNumber = query.clubNumber?.trim() ?? "";
    const clubName = query.clubName?.trim() || undefined;
    const name = query.name?.trim() || undefined;

    if (!isValidNuid(nuid)) {
        sendInvalidInput(reply, "Ungültige Spieler-ID.");
        return null;
    }

    if ((!organization || !clubNumber) && !name) {
        sendInvalidInput(reply, "organization und clubNumber oder name sind erforderlich.");
        return null;
    }

    return { nuid, organization, clubNumber, clubName, name };
}

export async function playerRoutes(app: FastifyInstance) {
    // Public TTR from the Andro ranking of the club, without a myTischtennis login.
    app.get("/api/players/:nuid/rating", async (request, reply) => {
        try {
            const { nuid } = request.params as { nuid: string };
            const input = parsePublicPlayerRequest(nuid, request.query as PublicPlayerQuery, reply);

            if (!input) {
                return reply;
            }

            const { value, meta } = await getPublicPlayerRating({
                nuid: input.nuid,
                name: input.name ?? "",
                organization: input.organization,
                clubNumber: input.clubNumber,
                clubName: input.clubName
            });

            return { data: value, meta };
        } catch (error) {
            request.log.error(error);
            return handleApiError(error, reply);
        }
    });

    // Estimated TTR and timeline from public match reports, without a myTischtennis login.
    app.get("/api/players/:nuid/ttr-estimate", async (request, reply) => {
        // A cold run causes dozens of myTT requests, so switched off for now.
        if (!config.features.ttrEstimate) {
            return reply.code(404).send({
                error: {
                    code: "FEATURE_DISABLED",
                    message: "Die TTR-Schätzung ist derzeit deaktiviert."
                }
            });
        }

        try {
            const { nuid } = request.params as { nuid: string };
            const input = parsePublicPlayerRequest(nuid, request.query as PublicPlayerQuery, reply);

            if (!input) {
                return reply;
            }

            const { value, meta } = await getPlayerTtrEstimate(input);

            return { data: value, meta };
        } catch (error) {
            request.log.error(error);
            return handleApiError(error, reply);
        }
    });

    // Die persönlichen Pfade gibt es nicht mehr: die App holt TTR, Verlauf und Head to Head auf dem Gerät.
    for (const path of [
        "/api/players/:nuid/ttr",
        "/api/players/:nuid/ttr-history",
        "/api/players/:nuid/head-to-head",
        "/api/players/:leftNuid/compare/:rightNuid"
    ]) {
        app.get(path, async (_request, reply) => handleApiError(new AppUpdateRequiredError(), reply));
    }
}

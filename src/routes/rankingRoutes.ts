import type { FastifyInstance } from "fastify";
import {
    getAndroPlacement,
    getAndroRankingPage,
    parseAndroRankingQuery,
    parseGender,
    type AndroRankingQuery
} from "../services/androRanking.js";
import { handleApiError, sendInvalidInput } from "../utils/errors.js";
import { normalizeNuid } from "../utils/nuid.js";

type PlacementQuery = {
    nuid?: string;
    name?: string;
    organization?: string;
    clubNumber?: string;
    clubName?: string;
    gender?: string;
};

export async function rankingRoutes(app: FastifyInstance) {
    // Andro Rangliste (Q-TTR) in Seiten zu 20 Zeilen, höchstens 15 Seiten (myTT zeigt ohne Login 300 Zeilen).
    // ?country=DE|all&gender=all|male|female&association=all|<Pattern>&birthFrom&birthTo&period=current|previous&page
    app.get("/api/rankings/andro", async (request, reply) => {
        const parsed = parseAndroRankingQuery(request.query as AndroRankingQuery);

        if (!parsed.ok) {
            return sendInvalidInput(reply, parsed.message);
        }

        try {
            const { value, meta } = await getAndroRankingPage(parsed.filter, parsed.page);

            return { data: value, meta };
        } catch (error) {
            request.log.error(error);
            return handleApiError(error, reply);
        }
    });

    // Ausschnitt um den eigenen Platz in der deutschen Rangliste, folgt nur dem Geschlechtsfilter.
    app.get("/api/rankings/andro/placement", async (request, reply) => {
        const query = request.query as PlacementQuery;

        const nuid = normalizeNuid(query.nuid ?? "");
        const organization = query.organization?.trim().toUpperCase() ?? "";
        const clubNumber = query.clubNumber?.trim() ?? "";
        const clubName = query.clubName?.trim() || undefined;
        const name = query.name?.trim() || undefined;
        const gender = parseGender(query.gender);

        if (nuid.length < 3) {
            return sendInvalidInput(reply, "Ungültige Spieler-ID.");
        }

        if (!gender) {
            return sendInvalidInput(reply, "gender muss all, male oder female sein.");
        }

        if ((!organization || !clubNumber) && !name) {
            return sendInvalidInput(reply, "organization und clubNumber oder name sind erforderlich.");
        }

        try {
            const { value, meta } = await getAndroPlacement({
                nuid,
                name,
                organization,
                clubNumber,
                clubName,
                gender
            });

            return { data: value, meta };
        } catch (error) {
            request.log.error(error);
            return handleApiError(error, reply);
        }
    });
}

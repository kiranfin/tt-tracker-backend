import type { FastifyInstance } from "fastify";
import { runCanary } from "../canary/runCanary.js";
import { handleApiError } from "../utils/errors.js";

// Protected by the x-api-key hook in server.ts (everything under /api/admin/).
export async function adminRoutes(app: FastifyInstance) {
    app.post("/api/admin/canary/run", async (request, reply) => {
        try {
            return await runCanary();
        } catch (error) {
            request.log.error(error);
            return handleApiError(error, reply);
        }
    });
}

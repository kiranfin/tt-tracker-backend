import type { FastifyInstance } from "fastify";
import { getCanarySnapshot, runCanary } from "../canary/runCanary.js";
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

    // Die Seite, die ein Canary Lauf bei einem Problem gespeichert hat (Fixture für den Fix).
    app.get("/api/admin/canary/snapshots/:id", async (request, reply) => {
        try {
            const { id } = request.params as { id: string };
            const snapshot = await getCanarySnapshot(id);

            if (!snapshot) {
                return reply.code(404).send({
                    error: { code: "NOT_FOUND", message: "Snapshot nicht gefunden." }
                });
            }

            // Als Text, nicht als HTML: Die Seite stammt von außen und soll im Browser nicht auf unserer Domain laufen.
            return reply
                .header("content-type", "text/plain; charset=utf-8")
                .header("x-content-type-options", "nosniff")
                .header("x-canary-probe", snapshot.probe)
                .header("x-canary-created-at", snapshot.createdAt)
                .send(snapshot.html);
        } catch (error) {
            request.log.error(error);
            return handleApiError(error, reply);
        }
    });
}

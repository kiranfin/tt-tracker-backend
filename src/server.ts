import "dotenv/config";
import Fastify from "fastify";
import compress from "@fastify/compress";
import cors from "@fastify/cors";

import { searchRoutes } from "./routes/searchRoutes.js";
import { clubRoutes } from "./routes/clubRoutes.js";
import { leagueRoutes } from "./routes/leagueRoutes.js";
import { meetingRoutes } from "./routes/meetingRoutes.js";
import { playerRoutes } from "./routes/playerRoutes.js";
import { snapshotRoutes } from "./routes/snapshotRoutes.js";
import { teamRoutes } from "./routes/teamRoutes.js";
import { rankingRoutes } from "./routes/rankingRoutes.js";
import { eventRoutes } from "./routes/eventRoutes.js";
import { adminRoutes } from "./routes/adminRoutes.js";
import { getLastCanaryReport, startCanarySchedule } from "./canary/runCanary.js";
import { getMailStatus, verifyMailTransport } from "./mailer.js";
import { getBackgroundJobStatus, startMaintenanceSchedule, stopMaintenanceSchedule } from "./services/jobs.js";
import { getDataStatus } from "./services/status.js";
import { getChallengeStatus, getRateLimitStatus } from "./upstream/rateLimiter.js";
import { flushCache, getCacheStatus, initCachePersistence } from "./cache/index.js";
import { getUpstreamUsage } from "./upstream/tracker.js";
import { requestContext, type RequestContext } from "./requestContext.js";
import { config } from "./config.js";
import { relayRoutes } from "./routes/relayRoutes.js";
import { attachRelayRequests, buildRelayUploader, getRelayStatus } from "./services/relay.js";
import { writeJsonLog } from "./logger.js";
import { myttSessionRoutes } from "./routes/myttSessionRoutes.js";
import { authRoutes } from "./routes/authRoutes.js";
import { passwordResetRoutes } from "./routes/passwordResetRoutes.js";
import { pageRoutes } from "./routes/pageRoutes.js";
import { attachOptionalAppUser } from "./authRequest.js";
import { getRequestContext } from "./requestContext.js";
import { closeDb, waitForDb } from "./db/client.js";
import { getDbStatus } from "./db/status.js";

// Ohne Postgres startet das Backend nicht: erst warten (bis 30 s), dann mit klarer Meldung abbrechen.
if (!config.db.url) {
    console.error(
        "DATABASE_URL fehlt. Beispiel: postgres://ttr_app:<passwort>@db:5432/ttr. Mit Docker baut docker-compose.yml sie aus DB_APP_PASSWORD."
    );
    process.exit(1);
}

try {
    await waitForDb();
} catch (error) {
    console.error(error instanceof Error ? error.message : error);
    process.exit(1);
}

await initCachePersistence();

const app = Fastify({
    logger: true,
    trustProxy: true
});

await app.register(cors, {
    origin: true
});

// Match reports are around 25 KB. Only gzip and deflate: OkHttp (React Native) unpacks gzip by itself, with
// Brotli that is not certain.
await app.register(compress, {
    global: true,
    threshold: 1024,
    encodings: ["gzip", "deflate"]
});

app.get("/health", async () => {
    return {
        ok: true,
        service: "tt-tracker-api"
    };
});

app.addHook("onRequest", (request, reply, done) => {
    const rawAppUserId = request.headers["x-tt-user-id"];
    const appUserId =
        typeof rawAppUserId === "string"
            ? rawAppUserId.trim().toLowerCase()
            : null;

    const context: RequestContext = {
        requestId: request.id,
        method: request.method,
        url: request.url,
        ip: request.ip,
        userAgent: request.headers["user-agent"],
        appUserId
    };

    // Device relay: the app fetches missing myTT answers itself and uploads them.
    if (config.relay.enabled && request.headers["x-tt-relay"] === "1") {
        context.relay = { uploader: buildRelayUploader(null, request.ip), misses: [], served: 0 };

        // Maximum age: the app wants e.g. on the start page data that is at most 5 minutes old. This only
        // applies over the relay, because then the phone fetches the data. The server IP never pays for it.
        const rawMaxAge = request.headers["x-tt-max-age"];
        const maxAgeSeconds = typeof rawMaxAge === "string" ? Number(rawMaxAge) : NaN;

        if (Number.isFinite(maxAgeSeconds) && maxAgeSeconds > 0) {
            context.maxAgeMs = Math.max(config.relay.minMaxAgeMs, maxAgeSeconds * 1000);
        }
    }

    requestContext.run(context, () => {
        void writeJsonLog("backend_request", {
            requestId: context.requestId,
            method: context.method,
            url: context.url,
            ip: context.ip,
            userAgent: context.userAgent,
            appUserId: context.appUserId
        });

        done();
    });
});

function getPathname(url: string) {
    return url.split("?")[0] ?? url;
}

function requiresBackendApiKey(url: string) {
    const pathname = getPathname(url);

    return (
        pathname === "/debug/status" ||
        pathname.startsWith("/api/admin/")
    );
}

app.addHook("preHandler", async (request, reply) => {
    if (!requiresBackendApiKey(request.url)) {
        return;
    }

    const expectedApiKey = process.env.TTTRACKER_API_KEY;

    if (!expectedApiKey) {
        return reply.code(503).send({
            error: {
                code: "API_KEY_NOT_CONFIGURED",
                message: "Admin-Zugriff ist nicht konfiguriert."
            }
        });
    }

    const providedApiKey = request.headers["x-api-key"];

    if (providedApiKey !== expectedApiKey) {
        return reply.code(401).send({
            error: {
                code: "UNAUTHORIZED",
                message: "Ungültiger API-Key."
            }
        });
    }
});

app.addHook("preHandler", async (request, reply) => {
    try {
        const user = await attachOptionalAppUser(request);

        const context = getRequestContext();

        if (context) {
            context.appUserId = user?.id ?? null;

            if (context.relay) {
                if (config.relay.requireAuth && !user) {
                    // No relay without a login: the request goes the classic way over the server.
                    context.relay = undefined;
                    context.maxAgeMs = undefined;
                } else {
                    context.relay.uploader = buildRelayUploader(user?.id, request.ip);
                }
            }
        }
    } catch (error) {
        request.log.error(error);

        return reply.code(401).send({
            error: {
                code: "INVALID_TOKEN",
                message: "Login ist ungültig oder abgelaufen. Bitte erneut einloggen."
            }
        });
    }
});

// If myTT answers are still missing, the app gets the requests together with the answer (also with an old
// state).
app.addHook("preSerialization", async (_request, _reply, payload) => {
    const misses = getRequestContext()?.relay?.misses;

    return misses && misses.length > 0 ? attachRelayRequests(payload, misses) : payload;
});

app.get("/debug/status", async () => {
    return {
        db: await getDbStatus(),
        challenge: getChallengeStatus(),
        backgroundJobs: getBackgroundJobStatus(),
        rateLimit: getRateLimitStatus(),
        data: getDataStatus(),
        cache: getCacheStatus(),
        upstream: getUpstreamUsage(),
        relay: getRelayStatus(),
        canary: getLastCanaryReport(),
        mail: getMailStatus()
    };
});

await app.register(authRoutes);
await app.register(passwordResetRoutes);
await app.register(pageRoutes);
await app.register(searchRoutes);
await app.register(playerRoutes);
await app.register(clubRoutes);
await app.register(rankingRoutes);
await app.register(leagueRoutes);
await app.register(meetingRoutes);
await app.register(myttSessionRoutes);
await app.register(snapshotRoutes);
await app.register(teamRoutes);
await app.register(eventRoutes);
await app.register(relayRoutes);
await app.register(adminRoutes);

const port = Number(process.env.PORT ?? 4001);

// On the server the backend stays behind the reverse proxy (127.0.0.1). Locally set HOST=0.0.0.0 so the phone
// on the WLAN reaches the backend.
const host = process.env.HOST?.trim() || "127.0.0.1";

try {
    await app.listen({
        port,
        host
    });

    app.log.info(`Server läuft auf http://${host}:${port}`);

    // Der Header x-tt-user-id ist ein Fake Login ohne Passwort. In Produktion darf er nie an sein.
    if (process.env.NODE_ENV === "production" && process.env.TTTRACKER_DEV_USER_HEADER_ENABLED === "true") {
        app.log.warn(
            "TTTRACKER_DEV_USER_HEADER_ENABLED=true in production: anyone can act as any user with the x-tt-user-id header. Set it to false."
        );
    }

    startCanarySchedule();
    startMaintenanceSchedule();

    // Accounts, reset tokens and grants live in Postgres. If the tables are missing (migration did not run) or the
    // DB is not reachable, registration and grants fail. That should show up in the log right at startup.
    void getDbStatus().then((status) => {
        if (status.ok) {
            app.log.info({ migration: status.migration }, "Database ok");
        } else {
            app.log.error(
                { db: status },
                "Database not usable: accounts and grants will fail. Run the migrate service (docker compose run --rm migrate)"
            );
        }
    });

    // Check the SMTP login once at startup, so a wrong password shows up here and not only when a user
    // misses their reset mail. Sends nothing.
    void verifyMailTransport().then((status) => {
        if (status.lastOk) {
            app.log.info("SMTP login ok, password reset mails can be sent");
        } else {
            app.log.warn({ mail: status.lastError }, "SMTP not usable, password reset mails will not be sent");
        }
    });

    // Persist the cache before exiting so a restart does not begin with an empty cache. If something hangs, the
    // timer ends the process after 20 s (Docker waits 30 s before it sends SIGKILL).
    for (const signal of ["SIGINT", "SIGTERM"] as const) {
        process.once(signal, () => {
            setTimeout(() => {
                console.error("Shutdown dauert zu lange, Prozess wird beendet.");
                process.exit(1);
            }, 20_000).unref();

            stopMaintenanceSchedule();

            void app
                .close()
                .then(() => flushCache())
                .then(() => closeDb())
                .catch((error) => console.error("Fehler beim Beenden", error))
                .finally(() => process.exit(0));
        });
    }
} catch (error) {
    app.log.error(error);
    process.exit(1);
}
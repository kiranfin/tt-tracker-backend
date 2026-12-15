import { mkdir, writeFile } from "node:fs/promises";
import { resolve } from "node:path";
import { config } from "../../config.js";
import { writeJsonLog } from "../../fileLogger.js";
import { sendAlertEmail } from "../../mailer.js";
import { getJsonFromMytt } from "../../mytt/request.js";
import { canRunBackgroundWork } from "../../upstream/rateLimiter.js";
import { fetchHtmlPage } from "../../sources/html/fetchPage.js";
import { CANARY_PROBES } from "../probes.js";
import { type CanaryDeps } from "./types.js";
import { createCanary, messageOf } from "./runner.js";

const SNAPSHOT_DIR = resolve("data/canary");

const defaultDeps: CanaryDeps = {
    probes: CANARY_PROBES,
    fetchApi: (probe) =>
        getJsonFromMytt({
            name: probe.name,
            path: probe.path,
            searchParams: probe.searchParams,
            // Raw, without a schema: validation happens in the probe.
            schema: { parse: (value) => value },
            extraHeaders: probe.extraHeaders
        }),
    fetchHtml: (probe) => {
        const searchParams = new URLSearchParams(probe.searchParams);
        searchParams.delete("_data");

        return fetchHtmlPage({ path: probe.path, searchParams });
    },
    saveSnapshot: async (probe, html) => {
        await mkdir(SNAPSHOT_DIR, { recursive: true });

        const file = resolve(SNAPSHOT_DIR, `${probe.name}-${new Date().toISOString().slice(0, 10)}.html`);

        await writeFile(file, html, "utf8");

        return file;
    },
    sendAlert: sendAlertEmail,
    now: () => new Date()
};

const canary = createCanary(defaultDeps);

export const runCanary = canary.run;

export const getLastCanaryReport = canary.lastReport;

const MIN_INTERVAL_HOURS = 24;

/**
 * Starts the regular run when CANARY_INTERVAL_HOURS is set, at most daily.
 * The run is suspended while myTischtennis blocks the server (challenge), a breaker is open, or the background budget does not cover all probes (two requests per probe).
 */
export function startCanarySchedule() {
    const { intervalHours } = config.canary;

    if (intervalHours <= 0) {
        return;
    }

    setInterval(() => {
        const needed = CANARY_PROBES.length * 2;

        if (!canRunBackgroundWork(needed)) {
            void writeJsonLog("canary_skipped", { reason: "upstream_busy_or_blocked", needed });
            return;
        }

        void runCanary().catch((error) => {
            void writeJsonLog("canary_error", { errorMessage: messageOf(error) });
        });
    }, Math.max(intervalHours, MIN_INTERVAL_HOURS) * 60 * 60 * 1000).unref();
}

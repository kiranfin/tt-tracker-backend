import { writeJsonLog } from "../../logger.js";
import { MailNotConfiguredError } from "../../mailer.js";
import { runInBackground } from "../../upstream/priority.js";
import { getRouteDataFromHtml, type JsonRecord } from "../../sources/html/remixContext.js";
import { type CanaryProbe } from "../probes.js";
import { type CanaryDeps, type ProbeResult, type ProbeStatus, type CanaryReport } from "./types.js";
import { diffPaths, stripVolatile } from "./diff.js";

export function messageOf(error: unknown) {
    return error instanceof Error ? `${error.name}: ${error.message}` : "unknown error";
}

async function runProbe(
    probe: CanaryProbe,
    deps: CanaryDeps
): Promise<{ result: ProbeResult; html?: string }> {
    const startedAt = Date.now();
    const failures: string[] = [];
    const divergences: string[] = [];

    let api: unknown;
    let html: string | undefined;
    let routeData: JsonRecord | undefined;

    try {
        api = await deps.fetchApi(probe);
    } catch (error) {
        failures.push(`API: ${messageOf(error)}`);
    }

    try {
        html = await deps.fetchHtml(probe);
        routeData = getRouteDataFromHtml(html, probe.routeId);
    } catch (error) {
        failures.push(`Seite: ${messageOf(error)}`);
    }

    if (api !== undefined) {
        try {
            probe.check(api, `${probe.name}:api`);
        } catch (error) {
            failures.push(`API Daten: ${messageOf(error)}`);
        }
    }

    if (routeData) {
        try {
            probe.check(routeData, `${probe.name}:html`);
        } catch (error) {
            failures.push(`Seiten Daten: ${messageOf(error)}`);
        }
    }

    if (failures.length === 0 && api !== undefined && routeData && html) {
        const diffs = diffPaths(stripVolatile(api), stripVolatile(routeData));

        if (diffs.length > 0) {
            divergences.push(`API und Seite unterscheiden sich an: ${diffs.join(", ")}`);
        }

        try {
            divergences.push(...(probe.compareWithPage?.({ html, routeData }) ?? []));
        } catch (error) {
            failures.push(`Seitenvergleich: ${messageOf(error)}`);
        }
    }

    const status: ProbeStatus =
        failures.length > 0 ? "failed" : divergences.length > 0 ? "diverged" : "ok";

    return {
        result: {
            name: probe.name,
            status,
            reasons: [...failures, ...divergences],
            durationMs: Date.now() - startedAt
        },
        html
    };
}

function buildAlertText(report: CanaryReport) {
    const problems = report.probes.filter((probe) => probe.status !== "ok");

    return [
        "Der Canary Lauf hat Abweichungen bei myTischtennis gefunden.",
        "Vermutlich hat sich ein Datenformat geändert. Die App liefert bis dahin ggf. ältere Daten aus dem Cache.",
        "",
        ...problems.flatMap((probe) => [
            `${probe.name}: ${probe.status}`,
            ...probe.reasons.map((reason) => `  - ${reason}`),
            ...(probe.snapshotId
                ? [`  Seite gespeichert: Snapshot ${probe.snapshotId} (GET /api/admin/canary/snapshots/${probe.snapshotId} mit x-api-key)`]
                : []),
            ""
        ]),
        `Lauf: ${report.startedAt}`
    ].join("\n");
}

export function createCanary(deps: CanaryDeps) {
    let previous: "unknown" | "ok" | "problem" = "unknown";
    let last: CanaryReport | null = null;
    let running: Promise<CanaryReport> | null = null;

    async function execute(): Promise<CanaryReport> {
        const startedAt = deps.now().toISOString();
        const probes: ProbeResult[] = [];

        // One after another: all requests go through the throttle anyway.
        for (const probe of deps.probes) {
            // Hintergrundarbeit: Nutzeranfragen gehen vor.
            const { result, html } = await runInBackground(() => runProbe(probe, deps));

            if (result.status !== "ok") {
                if (html) {
                    result.snapshotId = await deps.saveSnapshot(probe, html).catch(() => undefined);
                }

                void writeJsonLog("canary_problem", {
                    probe: result.name,
                    status: result.status,
                    reasons: result.reasons,
                    snapshotId: result.snapshotId
                });
            }

            probes.push(result);
        }

        const status = probes.every((probe) => probe.status === "ok") ? "ok" : "problem";
        const report: CanaryReport = {
            startedAt,
            finishedAt: deps.now().toISOString(),
            status,
            probes,
            alert: "not_needed"
        };

        // Send mail only on the switch to a problem, not on every run.
        if (status === "problem" && previous !== "problem") {
            const problemCount = probes.filter((probe) => probe.status !== "ok").length;

            try {
                await deps.sendAlert(
                    `TT-Tracker: myTischtennis Format prüfen (${problemCount} Probe${problemCount === 1 ? "" : "n"})`,
                    buildAlertText(report)
                );
                report.alert = "sent";
                previous = "problem";
            } catch (error) {
                if (error instanceof MailNotConfiguredError) {
                    report.alert = "not_configured";
                    previous = "problem";
                } else {
                    // The mail was not sent: try again on the next run.
                    report.alert = "failed";
                    void writeJsonLog("canary_mail_failed", { errorMessage: messageOf(error) });
                }
            }
        } else {
            previous = status;
        }

        void writeJsonLog("canary_run", {
            status: report.status,
            alert: report.alert,
            probes: probes.map(({ name, status: probeStatus }) => ({ name, status: probeStatus }))
        });

        last = report;

        return report;
    }

    return {
        run: (): Promise<CanaryReport> => {
            running ??= execute().finally(() => {
                running = null;
            });

            return running;
        },
        lastReport: () => last
    };
}

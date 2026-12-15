import { type CanaryProbe } from "../probes.js";

/**
 * Regularly checks fixed pages of an old season (the data no longer changes). For each probe the JSON API and
 * the web page are fetched separately and compared, both checked against the schema and plausibility rules. A
 * difference means myTischtennis changed the format before users notice.
 */

export type ProbeStatus = "ok" | "diverged" | "failed";

export type ProbeResult = {
    name: string;
    status: ProbeStatus;
    reasons: string[];
    durationMs: number;
    // Stored page (table canary_snapshots), as a fixture for the fix.
    // Available at GET /api/admin/canary/snapshots/:id.
    snapshotId?: string;
};

export type CanaryReport = {
    startedAt: string;
    finishedAt: string;
    status: "ok" | "problem";
    probes: ProbeResult[];
    alert: "sent" | "not_configured" | "failed" | "not_needed";
};

export type CanaryDeps = {
    probes: CanaryProbe[];
    fetchApi: (probe: CanaryProbe) => Promise<unknown>;
    fetchHtml: (probe: CanaryProbe) => Promise<string>;
    // Returns the ID of the stored page.
    saveSnapshot: (probe: CanaryProbe, html: string) => Promise<string | undefined>;
    sendAlert: (subject: string, text: string) => Promise<void>;
    now: () => Date;
};

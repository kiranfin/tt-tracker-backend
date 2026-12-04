import { writeJsonLog } from "../fileLogger.js";
import { purgeResetTokens } from "../passwordResetStore.js";
import { purgeUnsharedSnapshots } from "../store/snapshotStore.js";
import { purgeOldMeetings } from "../store/meetingStore.js";
import { purgeOldOpponentRatings } from "../store/opponentRatingStore.js";
import { runInBackground } from "../upstream/priority.js";
import { canRunBackgroundWork } from "../upstream/rateLimiter.js";

/**
 * Hintergrundjobs für Arbeit, auf die keine Antwort wartet (fehlende Logos, Andro Kandidatensuche).
 * Sie laufen nacheinander mit Hintergrund Priorität und damit im Budget für Hintergrundarbeit.
 * Ein Job pro Schlüssel gleichzeitig, bei Challenge oder leerem Budget wird nichts eingeplant.
 */

const MAX_PENDING_JOBS = 100;

const pending = new Set<string>();
let chain: Promise<void> = Promise.resolve();

/** Plant einen Job ein. false, wenn es ihn schon gibt, die Liste voll ist oder gerade nichts angefragt werden soll. */
export function scheduleBackground(key: string, run: () => Promise<unknown>): boolean {
    if (pending.has(key) || pending.size >= MAX_PENDING_JOBS || !canRunBackgroundWork()) {
        return false;
    }

    pending.add(key);

    chain = chain.then(async () => {
        try {
            await runInBackground(run);
        } catch (error) {
            void writeJsonLog("background_job_failed", {
                key,
                errorName: error instanceof Error ? error.name : "UnknownError",
                errorMessage: error instanceof Error ? error.message : "Unknown error"
            });
        } finally {
            pending.delete(key);
        }
    });

    return true;
}

export function getBackgroundJobStatus() {
    return { pending: pending.size, max: MAX_PENDING_JOBS };
}

/** Wartet, bis alle bisher eingeplanten Jobs durch sind (Tests). */
export function whenBackgroundIdle() {
    return chain;
}

const MAINTENANCE_INTERVAL_MS = 24 * 60 * 60 * 1000;

/**
 * Tägliches Aufräumen: alte Spielberichte und Gegnerwerte (länger als zwei Saisons) Snapshots von Besitzern,
 * die nichts mehr teilen (Freigabe abgelaufen) sowie abgelaufene und benutzte Reset Token. Jeder Schritt für sich, ein Fehler stoppt die anderen nicht.
 */
export async function runMaintenance(now = Date.now()) {
    const steps: Array<[string, () => Promise<number>]> = [
        ["meetings", () => purgeOldMeetings(now)],
        ["opponentRatings", () => purgeOldOpponentRatings(now)],
        ["unsharedSnapshots", () => purgeUnsharedSnapshots(now)],
        ["resetTokens", () => purgeResetTokens()]
    ];
    const deleted: Record<string, number> = {};

    for (const [name, run] of steps) {
        try {
            deleted[name] = await run();
        } catch (error) {
            void writeJsonLog("maintenance_failed", {
                step: name,
                errorName: error instanceof Error ? error.name : "UnknownError",
                errorMessage: error instanceof Error ? error.message : "Unknown error"
            });
        }
    }

    return deleted;
}

let maintenanceTimer: NodeJS.Timeout | null = null;

/** Läuft einmal sofort und dann alle 24 Stunden. Der Timer hält den Prozess nicht am Leben. */
export function startMaintenanceSchedule() {
    if (maintenanceTimer) {
        return;
    }

    void runMaintenance();

    maintenanceTimer = setInterval(() => void runMaintenance(), MAINTENANCE_INTERVAL_MS);
    maintenanceTimer.unref();
}

export function stopMaintenanceSchedule() {
    if (maintenanceTimer) {
        clearInterval(maintenanceTimer);
        maintenanceTimer = null;
    }
}

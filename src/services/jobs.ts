import { writeJsonLog } from "../fileLogger.js";
import { runInBackground } from "../upstream/priority.js";
import { canRunBackgroundWork } from "../upstream/rateLimiter.js";

/**
 * Background jobs for work nobody is waiting for (missing logos, Andro candidate search). They run one after
 * another with background priority and thus within the budget for background work. One job per key at a time,
 * nothing is scheduled during a challenge or with an empty budget.
 */

const MAX_PENDING_JOBS = 100;

const pending = new Set<string>();
let chain: Promise<void> = Promise.resolve();

/** Schedules a job. false if it already exists, the list is full or nothing should be requested right now. */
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

/** Waits until all jobs scheduled so far are done (tests). */
export function whenBackgroundIdle() {
    return chain;
}

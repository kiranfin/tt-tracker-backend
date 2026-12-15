import { LocalRateLimitError } from "./errors.js";
import type { UpstreamPriority } from "./priority.js";

const DEFAULT_WINDOW_MS = 30 * 60 * 1000;

type Entry = { at: number; priority: UpstreamPriority; kind?: string };

/**
 * Own budget: at most `budget` requests in the rolling window (default 30 minutes, the window of myTischtennis). Background work may use at most `backgroundShare` of it, the rest stays for cache misses a user is waiting for. 0 switches the budget off.
 *
 * `kindLimits` caps single data kinds (e.g. running match reports) so one kind never drains the budget alone. A limit of 0 or less counts as not set.
 */
export class RequestWindow {
    private readonly entries: Entry[] = [];

    constructor(
        private readonly budget: number,
        private readonly options: {
            windowMs?: number;
            backgroundShare?: number;
            kindLimits?: Record<string, number>;
            now?: () => number;
        } = {}
    ) {}

    private get windowMs() {
        return this.options.windowMs ?? DEFAULT_WINDOW_MS;
    }

    private get now() {
        return this.options.now ?? Date.now;
    }

    private get backgroundLimit() {
        return Math.floor(this.budget * (this.options.backgroundShare ?? 1));
    }

    private kindLimit(kind: string | undefined) {
        const limit = kind ? this.options.kindLimits?.[kind] : undefined;

        return limit !== undefined && limit > 0 ? limit : undefined;
    }

    assertAvailable(priority: UpstreamPriority = "interactive", kind?: string) {
        if (this.budget <= 0) {
            return;
        }

        this.prune();

        const kindLimit = this.kindLimit(kind);

        if (kind && kindLimit !== undefined) {
            const ofKind = this.entries.filter((entry) => entry.kind === kind);

            if (ofKind.length >= kindLimit) {
                // Something becomes free again as soon as the oldest entry of this kind leaves the window.
                throw new LocalRateLimitError(
                    Math.max(1000, ofKind[0].at + this.windowMs - this.now()),
                    "kind_budget_exhausted"
                );
            }
        }

        const total = this.entries.length;
        const background = this.entries.filter((entry) => entry.priority === "background").length;

        const exhausted =
            total >= this.budget || (priority === "background" && background >= this.backgroundLimit);

        if (exhausted) {
            // Something becomes free again as soon as the oldest entry of the affected share drops out.
            const relevant =
                priority === "background" && background >= this.backgroundLimit
                    ? this.entries.filter((entry) => entry.priority === "background")
                    : this.entries;

            throw new LocalRateLimitError(
                Math.max(1000, (relevant[0]?.at ?? this.now()) + this.windowMs - this.now()),
                "budget_exhausted"
            );
        }
    }

    record(priority: UpstreamPriority = "interactive", kind?: string) {
        this.entries.push({ at: this.now(), priority, kind });
    }

    /** How many background requests still fit into the budget (without the space for users). */
    remainingForBackground() {
        if (this.budget <= 0) {
            return Number.POSITIVE_INFINITY;
        }

        this.prune();

        const background = this.entries.filter((entry) => entry.priority === "background").length;

        return Math.max(
            0,
            Math.min(this.backgroundLimit - background, this.budget - this.entries.length)
        );
    }

    status() {
        this.prune();

        const used = this.entries.length;
        const background = this.entries.filter((entry) => entry.priority === "background").length;
        const resetInMs =
            this.entries.length > 0
                ? Math.max(0, this.entries[0].at + this.windowMs - this.now())
                : 0;

        const byKind: Record<string, { used: number; limit: number }> = {};

        for (const [kind, limit] of Object.entries(this.options.kindLimits ?? {})) {
            if (limit > 0) {
                byKind[kind] = {
                    used: this.entries.filter((entry) => entry.kind === kind).length,
                    limit
                };
            }
        }

        return {
            byKind,
            windowMinutes: Math.round(this.windowMs / 60000),
            max: this.budget,
            used,
            usedBackground: background,
            backgroundMax: this.budget > 0 ? this.backgroundLimit : null,
            remaining: this.budget === 0 ? null : Math.max(0, this.budget - used),
            resetInMs,
            resetInSeconds: Math.ceil(resetInMs / 1000),
            resetAt: resetInMs > 0 ? new Date(this.now() + resetInMs).toISOString() : null
        };
    }

    private prune() {
        const cutoff = this.now() - this.windowMs;

        while (this.entries.length > 0 && this.entries[0].at < cutoff) {
            this.entries.shift();
        }
    }
}

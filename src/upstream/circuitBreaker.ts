export type UpstreamResult = {
    status?: number;
    retryAfterHeader?: string | null;
    networkError?: boolean;
};

export type CircuitBreakerOptions = {
    baseBackoffMs: number;
    maxBackoffMs: number;
    serverErrorThreshold: number;
    now?: () => number;
    onOpen?: (reason: string, pauseMs: number) => void;
};

// A probe that never reports a result (e.g. aborted) does not block the next one forever.
const PROBE_TIMEOUT_MS = 2 * 60 * 1000;
const PROBE_BUSY_RETRY_MS = 10 * 1000;

export type Admission =
    | { allowed: true; probe: boolean }
    | { allowed: false; retryAfterMs: number };

function parseRetryAfterMs(header: string | null | undefined, now: number) {
    if (!header) {
        return undefined;
    }

    const seconds = Number(header);

    if (Number.isFinite(seconds) && seconds >= 0) {
        return seconds * 1000;
    }

    const date = Date.parse(header);

    return Number.isFinite(date) ? Math.max(0, date - now) : undefined;
}

/**
 * Pauses myTischtennis when the site itself throttles: on a 429 or several 5xx / network errors in a row.
 * Without Retry-After the pause grows exponentially.
 */
export class CircuitBreaker {
    private readonly now: () => number;
    private openUntil = 0;
    private backoffMs = 0;
    private consecutiveServerErrors = 0;
    private lastReason: string | null = null;
    private lastOpenedAt = 0;
    private timesOpened = 0;
    // Half-open: after the pause exactly one request may pass as a probe, only its result decides.
    private probeRequired = false;
    private probeStartedAt = 0;
    private probes = 0;
    private requiredSince = 0;

    constructor(private readonly options: CircuitBreakerOptions) {
        this.now = options.now ?? Date.now;
    }

    /** Resets the state (tests). */
    reset() {
        this.openUntil = 0;
        this.backoffMs = 0;
        this.consecutiveServerErrors = 0;
        this.lastReason = null;
        this.lastOpenedAt = 0;
        this.timesOpened = 0;
        this.probeRequired = false;
        this.probeStartedAt = 0;
        this.probes = 0;
        this.requiredSince = 0;
    }

    remainingMs() {
        return Math.max(0, this.openUntil - this.now());
    }

    /** true if myTischtennis itself throttled (429 or quota), not for outages. */
    isRateLimited() {
        return this.lastReason === "upstream_429" || this.lastReason === "upstream_quota";
    }

    /** Pauses until the end of the quota window without changing the backoff. An already longer pause stays. */
    pauseFor(reason: string, pauseMs: number) {
        const until = this.now() + Math.min(pauseMs, this.options.maxBackoffMs);

        if (until <= this.openUntil) {
            return;
        }

        this.openUntil = until;
        this.lastReason = reason;
        this.lastOpenedAt = this.now();
        this.timesOpened += 1;

        this.options.onOpen?.(reason, until - this.now());
    }

    /**
     * Decides whether a request may pass. After a pause that requires a probe (challenge) exactly one request
     * passes as a probe, all others wait for its result. The caller must call reportProbeSuccess,
     * reportChallenge or releaseProbe afterwards.
     */
    admit(): Admission {
        const remainingMs = this.remainingMs();

        if (remainingMs > 0) {
            return { allowed: false, retryAfterMs: remainingMs };
        }

        if (!this.probeRequired) {
            return { allowed: true, probe: false };
        }

        if (this.probeStartedAt > 0 && this.now() - this.probeStartedAt < PROBE_TIMEOUT_MS) {
            return { allowed: false, retryAfterMs: PROBE_BUSY_RETRY_MS };
        }

        this.probeStartedAt = this.now();
        this.probes += 1;

        return { allowed: true, probe: true };
    }

    /**
     * For requests that already passed admit() and then waited in the queue: is the permission still valid?
     * If a challenge was reported in the meantime, it is void, only the probe itself may continue despite the
     * probe requirement.
     */
    stillAdmitted(probe: boolean) {
        if (this.remainingMs() > 0) {
            return false;
        }

        return probe || !this.probeRequired;
    }

    /**
     * Challenge: pause with growing duration (base, then doubling up to max) and afterwards only one probe.
     * Reports from requests that were already in flight before the pause do not count twice.
     */
    reportChallenge() {
        if (this.remainingMs() > 0) {
            return;
        }

        if (!this.probeRequired) {
            this.requiredSince = this.now();
        }

        this.probeRequired = true;
        this.probeStartedAt = 0;
        this.open("upstream_challenge");
    }

    /** The probe came back without a challenge: closed again, the next case starts from scratch. */
    reportProbeSuccess() {
        this.probeRequired = false;
        this.probeStartedAt = 0;
        this.requiredSince = 0;
        this.backoffMs = 0;
    }

    /** The probe was not sent or got no answer: the next one may try. */
    releaseProbe() {
        this.probeStartedAt = 0;
    }

    challengeStatus() {
        const remainingMs = this.remainingMs();

        return {
            active: this.probeRequired,
            since: this.requiredSince > 0 ? new Date(this.requiredSince).toISOString() : null,
            nextProbeAt:
                this.probeRequired && this.openUntil > 0
                    ? new Date(this.openUntil).toISOString()
                    : null,
            probeInFlight: this.probeStartedAt > 0,
            retryAfterSeconds: Math.ceil(remainingMs / 1000),
            probes: this.probes
        };
    }

    report(result: UpstreamResult) {
        if (result.status === 429) {
            this.open("upstream_429", parseRetryAfterMs(result.retryAfterHeader, this.now()));
            return;
        }

        const isServerError =
            result.networkError === true ||
            (result.status !== undefined && result.status >= 500);

        if (isServerError) {
            this.consecutiveServerErrors += 1;

            if (this.consecutiveServerErrors >= this.options.serverErrorThreshold) {
                this.open(result.networkError ? "upstream_unreachable" : "upstream_5xx");
            }

            return;
        }

        this.consecutiveServerErrors = 0;

        if (result.status !== undefined && result.status < 400) {
            this.backoffMs = 0;
        }
    }

    status() {
        const remainingMs = this.remainingMs();

        return {
            state: remainingMs > 0 ? "open" : this.probeRequired ? "half_open" : "closed",
            retryAfterSeconds: Math.ceil(remainingMs / 1000),
            openUntil: remainingMs > 0 ? new Date(this.openUntil).toISOString() : null,
            reason: this.lastReason,
            lastOpenedAt:
                this.lastOpenedAt > 0 ? new Date(this.lastOpenedAt).toISOString() : null,
            timesOpened: this.timesOpened,
            consecutiveServerErrors: this.consecutiveServerErrors,
            nextBackoffSeconds: Math.round(this.nextBackoffMs() / 1000)
        };
    }

    private nextBackoffMs() {
        return this.backoffMs > 0
            ? Math.min(this.backoffMs * 2, this.options.maxBackoffMs)
            : this.options.baseBackoffMs;
    }

    private open(reason: string, retryAfterMs?: number) {
        const hasRetryAfter = retryAfterMs !== undefined && retryAfterMs > 0;
        const nextBackoffMs = this.nextBackoffMs();

        const pauseMs = hasRetryAfter
            ? Math.min(retryAfterMs, this.options.maxBackoffMs)
            : nextBackoffMs;

        this.backoffMs = hasRetryAfter ? 0 : nextBackoffMs;
        this.openUntil = this.now() + pauseMs;
        this.lastReason = reason;
        this.lastOpenedAt = this.now();
        this.timesOpened += 1;
        this.consecutiveServerErrors = 0;

        this.options.onOpen?.(reason, pauseMs);
    }
}

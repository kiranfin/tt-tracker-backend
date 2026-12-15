export class UpstreamError extends Error {
    constructor(
        message: string,
        // HTTP status if myTischtennis answered. Without status: network, timeout, wrong format.
        readonly status?: number
    ) {
        super(message);
        this.name = "UpstreamError";
    }
}

export class UpstreamRateLimitError extends Error {
    constructor() {
        super("myTischtennis rate limit reached");
        this.name = "UpstreamRateLimitError";
    }
}

/**
 * myTischtennis redirects the request to the verification page (/verify, bot protection with captcha). That
 * is no rate limit but a block of the server IP. It is never circumvented.
 */
export class UpstreamChallengeError extends Error {
    constructor(readonly location?: string) {
        super("myTischtennis requires a human verification for this IP");
        this.name = "UpstreamChallengeError";
    }
}

/**
 * Device relay: the answer from myTischtennis is still missing, the app has to fetch and upload it. No outage
 * of myTischtennis, hence no retry delay and no error counting in the cache.
 */
export class RelayRequiredError extends Error {
    readonly skipRetryDelay = true;

    constructor() {
        super("The device must fetch this data from myTischtennis");
        this.name = "RelayRequiredError";
    }
}

/** A device uploads too many relay answers. */
export class RelayThrottledError extends Error {
    constructor() {
        super("Too many relay uploads from this device");
        this.name = "RelayThrottledError";
    }
}

/** myTischtennis answered, but the data no longer match the expected format. */
export class UpstreamFormatError extends Error {
    constructor(
        readonly source: string,
        readonly issues: string[]
    ) {
        super(`Unexpected upstream data format in ${source}: ${issues.join("; ")}`);
        this.name = "UpstreamFormatError";
    }
}

export class UpstreamDisabledError extends Error {
    constructor() {
        super("myTischtennis upstream disabled");
        this.name = "UpstreamDisabledError";
    }
}

// breaker_open: myTischtennis throttled (429 or quota almost empty).
// upstream_unavailable: myTischtennis hung or returned 5xx, the breaker spares it for a short time.
// kind_budget_exhausted: the data kind (e.g. running match reports) used up its share of the budget.
// upstream_challenge: myTischtennis demands a verification, nothing is sent until the next probe.
export type LocalRateLimitReason =
    | "budget_exhausted"
    | "kind_budget_exhausted"
    | "queue_full"
    | "breaker_open"
    | "upstream_unavailable"
    | "upstream_challenge";

/** An own limit applies, myTischtennis itself was not asked. */
export class LocalRateLimitError extends Error {
    constructor(
        readonly retryAfterMs: number,
        readonly reason: LocalRateLimitReason = "budget_exhausted"
    ) {
        super(
            reason === "breaker_open" ||
                reason === "upstream_unavailable" ||
                reason === "upstream_challenge"
                ? "myTischtennis is temporarily paused"
                : "Local upstream request limit reached"
        );
        this.name = "LocalRateLimitError";
    }
}

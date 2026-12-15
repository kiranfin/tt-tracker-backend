export type UpstreamRequest = {
    method: "GET" | "POST";
    url: URL;
    // Path without query, for logs and statistics.
    path: string;
    headers: Record<string, string>;
    body?: URLSearchParams;
    timeoutMs: number;
    // Abort if the response is larger (web pages only).
    maxBytes?: number;
    // Default true. false bypasses queue and emergency brake and is only meant for exceptions.
    countTowardsLocalRateLimit?: boolean;
    logExtra?: Record<string, unknown>;
};

export type UpstreamTextResponse = {
    response: Response;
    bodyText: string;
    // URL nach allen Weiterleitungen.
    finalUrl: string;
};

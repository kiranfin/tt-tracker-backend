import { config } from "../config.js";
import { markLoadOrigin } from "../cache/index.js";
import { writeJsonLog } from "../fileLogger.js";
import { getRequestContext } from "../requestContext.js";
import {
    LocalRateLimitError,
    RelayRequiredError,
    UpstreamError,
    UpstreamFormatError
} from "../upstream/errors.js";
import { trackSourceResult, type SourceKind } from "../upstream/tracker.js";
import { RemixContextParseError } from "./html/remixContext.js";

// Only errors where the other path can help. Not included:
// - Session errors, disabled upstream and local limits (hourly limit, breaker after 429): the same source would give the same result. Exception: breaker due to an outage. It only applies to one lane (API or web page), the other path may work.
// - 4xx (e.g. 404): the page would give the same answer, the fallback would only double the requests.
// - 429: the breaker is open afterwards anyway.
// - Format errors, unless the caller has an independent second parser (fallbackOnFormatError).
function canFallBack(error: unknown, fallbackOnFormatError: boolean) {
    if (error instanceof UpstreamError) {
        return error.status === undefined || error.status >= 500;
    }

    if (error instanceof LocalRateLimitError) {
        return error.reason === "upstream_unavailable";
    }

    if (error instanceof UpstreamFormatError || error instanceof RemixContextParseError) {
        return fallbackOnFormatError;
    }

    return false;
}

function logSource(params: {
    name: string;
    source: SourceKind;
    ok: boolean;
    error?: unknown;
}) {
    trackSourceResult(params);

    const context = getRequestContext();

    void writeJsonLog("source_result", {
        requestId: context?.requestId,
        name: params.name,
        source: params.source,
        ok: params.ok,
        errorName: params.error instanceof Error ? params.error.name : undefined,
        errorMessage: params.error instanceof Error ? params.error.message : undefined,
        issues: params.error instanceof UpstreamFormatError ? params.error.issues : undefined
    });
}

async function runStep<T>(
    name: string,
    source: SourceKind,
    run: () => Promise<T>
): Promise<T> {
    try {
        if (source === "api" && config.upstream.forceApiFailure) {
            throw new UpstreamError("API failure forced by MYTT_FORCE_API_FAILURE");
        }

        const value = await run();

        logSource({ name, source, ok: true });

        return value;
    } catch (error) {
        // A relay miss is no error of the source, the phone still has to fetch the answer.
        if (!(error instanceof RelayRequiredError)) {
            logSource({ name, source, ok: false, error });
        }

        throw error;
    }
}

/**
 * Tries `primary`, on an error of exactly this path then `fallback`. Default is API first, web page as fallback. For pages where the web page is the main path (league table), flip it with primarySource: "html".
 *
 * If the value comes from the HTML fallback, that is noted as origin "html" on the running readThrough. If both fail, the error of the API path is thrown.
 */
export async function fetchWithFallback<T>(params: {
    name: string;
    primary: () => Promise<T>;
    fallback: () => Promise<T>;
    primarySource?: SourceKind;
    // Also try the other path on format errors (UpstreamFormatError, RemixContextParseError). Only useful if
    // its parser works independently of the first.
    fallbackOnFormatError?: boolean;
}): Promise<T> {
    const primarySource = params.primarySource ?? "api";
    const fallbackSource: SourceKind = primarySource === "api" ? "html" : "api";

    try {
        return await runStep(params.name, primarySource, params.primary);
    } catch (primaryError) {
        if (!canFallBack(primaryError, params.fallbackOnFormatError ?? false)) {
            throw primaryError;
        }

        if (fallbackSource === "html" && !config.upstream.htmlFallbackEnabled) {
            throw primaryError;
        }

        try {
            const value = await runStep(params.name, fallbackSource, params.fallback);

            if (fallbackSource === "html") {
                markLoadOrigin("html");
            }

            return value;
        } catch (fallbackError) {
            // Device relay: the fallback waits for an answer from the phone. That must go through, otherwise
            // the app gets no RELAY_REQUIRED and the server fetches the data itself in the end.
            if (fallbackError instanceof RelayRequiredError) {
                throw fallbackError;
            }

            // Throw the error of the API side, handleApiError knows it.
            throw primarySource === "api" ? primaryError : fallbackError;
        }
    }
}

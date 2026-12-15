import type { ReadThroughResult } from "../cache/index.js";

export function buildMeta(
    result: Pick<ReadThroughResult<unknown>, "source" | "origin" | "fetchedAt">,
    extra?: Record<string, unknown>
) {
    return {
        // "relay" is only an origin: for the app a freshly loaded value is still "upstream".
        source: result.source === "relay" ? "upstream" : result.source,
        origin: result.origin,
        fetchedAt: result.fetchedAt,
        ...extra
    };
}

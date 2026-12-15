import { isDeepStrictEqual } from "node:util";

const MAX_DIFFS = 5;

// The token in download links differs on every request.
export function stripVolatile(value: unknown): unknown {
    if (typeof value === "string") {
        return value
            .replace(/([?&])historicalDataToken=[^&#\s"]*&?/g, "$1")
            .replace(/[?&]$/, "");
    }

    if (Array.isArray(value)) {
        return value.map(stripVolatile);
    }

    if (typeof value === "object" && value !== null) {
        return Object.fromEntries(
            Object.entries(value).map(([key, entry]) => [key, stripVolatile(entry)])
        );
    }

    return value;
}

/** Paths where two values differ (at most `limit`). */
export function diffPaths(left: unknown, right: unknown, limit = MAX_DIFFS, path = "$"): string[] {
    if (isDeepStrictEqual(left, right)) {
        return [];
    }

    if (Array.isArray(left) && Array.isArray(right)) {
        const diffs: string[] = [];

        if (left.length !== right.length) {
            diffs.push(`${path} (length ${left.length} vs ${right.length})`);
        }

        for (let index = 0; index < Math.min(left.length, right.length) && diffs.length < limit; index += 1) {
            diffs.push(...diffPaths(left[index], right[index], limit - diffs.length, `${path}[${index}]`));
        }

        return diffs.slice(0, limit);
    }

    if (
        typeof left === "object" && left !== null && !Array.isArray(left) &&
        typeof right === "object" && right !== null && !Array.isArray(right)
    ) {
        const a = left as Record<string, unknown>;
        const b = right as Record<string, unknown>;
        const diffs: string[] = [];

        for (const key of new Set([...Object.keys(a), ...Object.keys(b)])) {
            if (diffs.length >= limit) {
                break;
            }

            if (!(key in a) || !(key in b)) {
                diffs.push(`${path}.${key} (only in ${key in a ? "API" : "page"})`);
            } else {
                diffs.push(...diffPaths(a[key], b[key], limit - diffs.length, `${path}.${key}`));
            }
        }

        return diffs.slice(0, limit);
    }

    return [path];
}

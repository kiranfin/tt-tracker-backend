export function asRecord(value: unknown): Record<string, unknown> {
    if (!value || typeof value !== "object" || Array.isArray(value)) {
        return {};
    }

    return value as Record<string, unknown>;
}

export function asNullableNumber(value: unknown): number | null {
    if (typeof value === "number" && Number.isFinite(value)) {
        return value;
    }

    if (typeof value === "string" && value.trim().length > 0) {
        const parsed = Number(value.replace(",", "."));

        if (Number.isFinite(parsed)) {
            return parsed;
        }
    }

    return null;
}

function asNullableString(value: unknown): string | null {
    if (typeof value === "string" && value.trim().length > 0) {
        return value;
    }

    if (typeof value === "number" && Number.isFinite(value)) {
        return String(value);
    }

    return null;
}

export function roundNumber(value: number | null, digits = 1) {
    if (value === null || !Number.isFinite(value)) {
        return null;
    }

    const factor = 10 ** digits;
    return Math.round(value * factor) / factor;
}

export function firstNumber(
    record: Record<string, unknown>,
    keys: string[]
): number | null {
    for (const key of keys) {
        const value = asNullableNumber(record[key]);

        if (value !== null) {
            return value;
        }
    }

    return null;
}

export function firstString(
    record: Record<string, unknown>,
    keys: string[]
): string | null {
    for (const key of keys) {
        const value = asNullableString(record[key]);

        if (value !== null) {
            return value;
        }
    }

    return null;
}

export function parseTimestamp(value: string | null) {
    if (!value) return null;

    const timestamp = Date.parse(value);

    return Number.isFinite(timestamp) ? timestamp : null;
}

/** Date keys (`2026-09-12`) under which club schedule responses group their meetings. */
export const DATE_KEY = /^\d{4}-\d{2}-\d{2}$/;

/** Narrows an unknown value to an array without leaking `any`. */
export function asUnknownArray(value: unknown): unknown[] {
    return Array.isArray(value) ? (value as unknown[]) : [];
}

/**
 * All meeting entries of a club schedule response. Depending on the answer they sit flat in `meetings`
 * or in lists under date keys in `data`.
 */
export function clubScheduleEntries(data: Record<string, unknown>): unknown[] {
    const dated = Object.entries(data)
        .filter(([key]) => DATE_KEY.test(key))
        .flatMap(([, list]) => asUnknownArray(list));

    return [...asUnknownArray(data.meetings), ...dated];
}

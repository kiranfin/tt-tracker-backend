export function normalizeNuid(nuid: string) {
    return nuid.trim().toUpperCase();
}

/** For head to head myTischtennis expects the ID without the NU prefix. */
export function toHeadToHeadOtherUser(nuid: string) {
    const normalized = normalizeNuid(nuid);

    if (normalized.startsWith("NU")) {
        return normalized.slice(2);
    }

    return normalized;
}

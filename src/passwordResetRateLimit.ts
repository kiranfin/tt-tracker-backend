// In-memory rate limit for password-reset requests, keyed by normalized email.
// The key is the address that was typed, whether or not an account exists, so telling the caller about the
// limit leaks nothing about which emails are registered.

const WINDOW_MS = 15 * 60 * 1000;
const MAX_REQUESTS_PER_WINDOW = 3;

const attemptsByKey = new Map<string, number[]>();

export type ResetRequestDecision = { allowed: true } | { allowed: false; retryAfterMs: number };

export function checkPasswordResetRequest(key: string): ResetRequestDecision {
    const now = Date.now();
    const windowStart = now - WINDOW_MS;

    const recent = (attemptsByKey.get(key) ?? []).filter(
        (timestamp) => timestamp > windowStart
    );

    if (recent.length >= MAX_REQUESTS_PER_WINDOW) {
        attemptsByKey.set(key, recent);

        return { allowed: false, retryAfterMs: Math.max(1000, (recent[0] ?? now) + WINDOW_MS - now) };
    }

    recent.push(now);
    attemptsByKey.set(key, recent);

    return { allowed: true };
}

/** Nur für Tests. */
export function resetPasswordResetRateLimit() {
    attemptsByKey.clear();
}

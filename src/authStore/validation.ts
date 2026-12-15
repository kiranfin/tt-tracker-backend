import { InvalidUsernameError, MIN_PASSWORD_LENGTH, PasswordTooShortError, InvalidEmailError } from "./errors.js";

export function normalizeUsername(username: string) {
    return username.trim().toLowerCase();
}

export function assertValidUsername(username: string) {
    const normalized = normalizeUsername(username);

    if (normalized.length < 2 || normalized.length > 32) {
        throw new InvalidUsernameError("length");
    }

    if (!/^[a-z0-9._-]+$/.test(normalized)) {
        throw new InvalidUsernameError("characters");
    }

    return normalized;
}

export function assertValidPassword(password: string) {
    if (password.length < MIN_PASSWORD_LENGTH) {
        throw new PasswordTooShortError();
    }
}

export function normalizeEmail(email: string) {
    return email.trim().toLowerCase();
}

function isValidEmail(email: string) {
    return /^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email);
}

export function assertValidEmail(email: string) {
    const normalized = normalizeEmail(email);

    if (!isValidEmail(normalized)) {
        throw new InvalidEmailError();
    }

    return normalized;
}

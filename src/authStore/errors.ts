export class UsernameAlreadyExistsError extends Error {
    constructor() {
        super("Username already exists");
        this.name = "UsernameAlreadyExistsError";
    }
}

export class EmailAlreadyExistsError extends Error {
    constructor() {
        super("Email already exists");
        this.name = "EmailAlreadyExistsError";
    }
}

export class UserNotFoundError extends Error {
    constructor() {
        super("User not found");
        this.name = "UserNotFoundError";
    }
}

export class InvalidCredentialsError extends Error {
    constructor() {
        super("Invalid credentials");
        this.name = "InvalidCredentialsError";
    }
}

export class InvalidUsernameError extends Error {
    constructor(readonly reason: "length" | "characters") {
        super("Invalid username");
        this.name = "InvalidUsernameError";
    }
}

export class PasswordTooShortError extends Error {
    constructor() {
        super("Password too short");
        this.name = "PasswordTooShortError";
    }
}

export class InvalidEmailError extends Error {
    constructor() {
        super("Invalid email");
        this.name = "InvalidEmailError";
    }
}

export const MIN_PASSWORD_LENGTH = 8;

import type { FastifyReply } from "fastify";
import { ZodError } from "zod";
import { AppUserRequiredError, InvalidAppUserError } from "../../appUser.js";
import { InvalidTokenError } from "../../authToken.js";
import { InvalidEmailError, InvalidUsernameError, MIN_PASSWORD_LENGTH, PasswordTooShortError, UserNotFoundError } from "../../authStore.js";
import { AccountStoreUnavailableError } from "../../db/errors.js";

/** The route is gone because the app now fetches the data on the device itself. */
export class AppUpdateRequiredError extends Error {
    constructor() {
        super("App update required");
        this.name = "AppUpdateRequiredError";
    }
}

/** Invalid input, account, token and app update errors. */
export function mapInputAndAccountError(error: unknown, reply: FastifyReply): FastifyReply | null {
    if (error instanceof ZodError) {
        return reply.code(400).send({
            error: {
                code: "INVALID_INPUT",
                message: "Ungültige Eingabe.",
                details: error.flatten()
            }
        });
    }

    // Inputs at registration and e-mail change: each cause has its own code, the app shows its own text for
    // it. Before, an uncaught error and thus a 500 came here.
    if (error instanceof InvalidUsernameError) {
        return reply.code(400).send({
            error: {
                code: "INVALID_USERNAME",
                reason: error.reason,
                message:
                    error.reason === "length"
                        ? "Der Benutzername muss 2 bis 32 Zeichen lang sein."
                        : "Im Benutzernamen sind nur Buchstaben a bis z, Zahlen, Punkt, Unterstrich und Minus erlaubt (keine Leerzeichen, Umlaute oder @)."
            }
        });
    }

    if (error instanceof PasswordTooShortError) {
        return reply.code(400).send({
            error: {
                code: "PASSWORD_TOO_SHORT",
                message: `Das Passwort muss mindestens ${MIN_PASSWORD_LENGTH} Zeichen haben.`
            }
        });
    }

    if (error instanceof InvalidEmailError) {
        return reply.code(400).send({
            error: {
                code: "INVALID_EMAIL",
                message: "Diese E-Mail-Adresse ist ungültig."
            }
        });
    }

    // The accounts database is not reachable. That is a server problem, the input is fine.
    if (error instanceof AccountStoreUnavailableError) {
        return reply.code(503).send({
            error: {
                code: "ACCOUNT_STORE_UNAVAILABLE",
                message: "Konten können auf dem Server gerade nicht gespeichert werden. Bitte später erneut versuchen."
            }
        });
    }

    if (error instanceof InvalidTokenError) {
        return reply.code(401).send({
            error: {
                code: "INVALID_TOKEN",
                message: "Login ist ungültig oder abgelaufen. Bitte erneut einloggen."
            }
        });
    }

    if (error instanceof AppUserRequiredError) {
        return reply.code(401).send({
            error: {
                code: "APP_USER_REQUIRED",
                message:
                    "Für diese Funktion muss ein App-User angegeben werden."
            }
        });
    }

    if (error instanceof UserNotFoundError) {
        return reply.code(404).send({
            error: {
                code: "USER_NOT_FOUND",
                message: "Benutzer wurde nicht gefunden."
            }
        });
    }

    if (error instanceof InvalidAppUserError) {
        return reply.code(400).send({
            error: {
                code: "INVALID_APP_USER",
                message: "Ungültige App-User-ID."
            }
        });
    }

    if (error instanceof AppUpdateRequiredError) {
        return reply.code(410).send({
            error: {
                code: "APP_UPDATE_REQUIRED",
                message: "Bitte aktualisiere die App."
            }
        });
    }

    return null;
}

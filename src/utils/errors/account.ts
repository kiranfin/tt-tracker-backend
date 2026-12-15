import type { FastifyReply } from "fastify";
import { ZodError } from "zod";
import { AppUserRequiredError, InvalidAppUserError } from "../../appUser.js";
import { MyttAccountRequiredError, MyttSessionExpiredError } from "../../myttSessionStore.js";
import { InvalidTokenError } from "../../authToken.js";
import { InvalidEmailError, InvalidUsernameError, MIN_PASSWORD_LENGTH, PasswordTooShortError, UserNotFoundError } from "../../authStore.js";
import { AccountStoreError } from "../../jsonStore.js";

/** Invalid input, account, token and myTischtennis session errors. */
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

    // The accounts file is not readable or writable. That is a server problem, the input is fine.
    if (error instanceof AccountStoreError) {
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

    if (error instanceof MyttAccountRequiredError) {
        return reply.code(403).send({
            error: {
                code: "MYTT_ACCOUNT_REQUIRED",
                message:
                    "Für diese Funktion ist eine eigene oder freigegebene myTischtennis-Session nötig."
            }
        });
    }

    if (error instanceof MyttSessionExpiredError) {
        return reply.code(401).send({
            error: {
                code: error.delegated
                    ? "MYTT_SHARED_SESSION_EXPIRED"
                    : "MYTT_AUTH_EXPIRED",
                message: error.delegated
                    ? "Die freigegebene myTischtennis-Session ist abgelaufen."
                    : "Deine myTischtennis-Session ist abgelaufen. Bitte Cookie erneuern."
            }
        });
    }

    return null;
}

import type { FastifyInstance } from "fastify";
import { z } from "zod";
import {
    EmailAlreadyExistsError,
    findAppUserByEmail,
    InvalidEmailError,
    MIN_PASSWORD_LENGTH,
    PasswordTooShortError,
    setAppUserEmail,
    setAppUserPassword
} from "../authStore.js";
import {
    consumeResetToken,
    createResetToken,
    InvalidResetTokenError
} from "../passwordResetStore.js";
import { describeMailError, isMailConfigured, type MailError, sendPasswordResetEmail } from "../mailer.js";
import { writeJsonLog } from "../fileLogger.js";
import { checkPasswordResetRequest } from "../passwordResetRateLimit.js";
import { getRequiredAppUserId } from "../appUser.js";
import { handleApiError } from "../utils/errors.js";

// Das Format der Adresse prüft die Route selbst (INVALID_EMAIL), damit die App einen eigenen Text zeigen kann.
const RequestResetBodySchema = z.object({
    email: z.string().max(320)
});

const ResetPasswordBodySchema = z.object({
    token: z.string().min(1).max(500),
    password: z.string().max(200)
});

const SetEmailBodySchema = z.object({
    email: z.string().max(320)
});

const EMAIL_FORMAT = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;

// Generic response for the request endpoint — identical whether or not the
// email belongs to a user, to prevent account enumeration.
const GENERIC_RESET_RESPONSE = {
    data: {
        ok: true,
        message:
            "Falls ein Konto mit dieser E-Mail existiert, wurde eine E-Mail zum Zurücksetzen verschickt."
    }
};

// The caller always gets the generic answer. The log (operators only) says what really happened, without the
// address, so a missing mail can be traced: no account for that address, rate limit or a failing SMTP login.
async function logResetOutcome(
    outcome: "sent" | "no_user" | "rate_limited" | "mail_failed" | "mail_not_configured",
    mailError?: MailError
) {
    await writeJsonLog("password_reset_request", {
        outcome,
        ...(mailError ? { mailError } : {})
    });
}

export async function passwordResetRoutes(app: FastifyInstance) {
    app.post("/api/auth/request-password-reset", async (request, reply) => {
        try {
            const body = RequestResetBodySchema.parse(request.body);
            const email = body.email.trim().toLowerCase();

            if (!EMAIL_FORMAT.test(email)) {
                throw new InvalidEmailError();
            }

            // Ob der Server Mails verschicken kann, hängt nicht von der Adresse ab. Das darf der Aufrufer also
            // erfahren, ohne dass sich daraus ablesen lässt, welche Adressen registriert sind.
            if (!isMailConfigured()) {
                await logResetOutcome("mail_not_configured");

                return reply.code(503).send({
                    error: {
                        code: "MAIL_UNAVAILABLE",
                        message: "Der Mailversand ist auf dem Server gerade nicht eingerichtet."
                    }
                });
            }

            // Der Schlüssel ist die getippte Adresse, egal ob es ein Konto gibt. Die Antwort verrät also nichts.
            const decision = checkPasswordResetRequest(email);

            if (!decision.allowed) {
                await logResetOutcome("rate_limited");

                const retryAfterSeconds = Math.ceil(decision.retryAfterMs / 1000);
                const retryAfterMinutes = Math.ceil(retryAfterSeconds / 60);

                reply.header("Retry-After", String(retryAfterSeconds));

                return reply.code(429).send({
                    error: {
                        code: "RESET_RATE_LIMITED",
                        message: `Für diese Adresse wurde gerade schon mehrfach eine Mail angefordert. Bitte in etwa ${retryAfterMinutes} Minuten erneut versuchen.`,
                        retryAfterSeconds,
                        retryAfterMinutes
                    }
                });
            }

            const user = await findAppUserByEmail(email);

            if (!user?.email) {
                await logResetOutcome("no_user");
                return GENERIC_RESET_RESPONSE;
            }

            const rawToken = await createResetToken(user.id);

            try {
                await sendPasswordResetEmail(user.email, rawToken);
                await logResetOutcome("sent");
            } catch (mailError) {
                // Never surface mail/config failures to the caller — that
                // would leak whether the email exists. Log for operators.
                request.log.error(mailError);
                await logResetOutcome("mail_failed", describeMailError(mailError));
            }

            return GENERIC_RESET_RESPONSE;
        } catch (error) {
            request.log.error(error);
            return handleApiError(error, reply);
        }
    });

    app.post("/api/auth/reset-password", async (request, reply) => {
        try {
            const body = ResetPasswordBodySchema.parse(request.body);

            // Vor dem Einlösen prüfen, sonst ist der Link mit einem zu kurzen Passwort verbraucht.
            if (body.password.length < MIN_PASSWORD_LENGTH) {
                throw new PasswordTooShortError();
            }

            const userId = await consumeResetToken(body.token);
            await setAppUserPassword(userId, body.password);

            return {
                data: {
                    ok: true
                }
            };
        } catch (error) {
            if (error instanceof InvalidResetTokenError) {
                return reply.code(400).send({
                    error: {
                        code: "INVALID_RESET_TOKEN",
                        message:
                            "Der Link ist ungültig oder abgelaufen. Bitte fordere einen neuen an."
                    }
                });
            }

            request.log.error(error);
            return handleApiError(error, reply);
        }
    });

    app.post("/api/auth/email", async (request, reply) => {
        try {
            const userId = getRequiredAppUserId(request);
            const body = SetEmailBodySchema.parse(request.body);

            const user = await setAppUserEmail(userId, body.email);

            return {
                data: {
                    user
                }
            };
        } catch (error) {
            if (error instanceof EmailAlreadyExistsError) {
                return reply.code(409).send({
                    error: {
                        code: "EMAIL_EXISTS",
                        message: "Diese E-Mail-Adresse wird bereits verwendet."
                    }
                });
            }

            request.log.error(error);
            return handleApiError(error, reply);
        }
    });
}

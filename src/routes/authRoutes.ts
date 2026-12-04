import type { FastifyInstance } from "fastify";
import { z } from "zod";
import { createAccessToken } from "../authToken.js";
import {
    createAppUser,
    EmailAlreadyExistsError,
    InvalidCredentialsError,
    UsernameAlreadyExistsError,
    verifyAppUserLogin
} from "../authStore.js";
import { getRequiredAppUserId } from "../appUser.js";
import { deleteAccount } from "../services/account.js";
import { handleApiError } from "../utils/errors.js";

// Die Form (Länge, erlaubte Zeichen, Mindestlänge) prüft der authStore mit eigenen Fehlercodes. Hier steht nur,
// dass die Felder Text sind, damit ein zu kurzer Wert nicht als allgemeines "Ungültige Eingabe" endet.
const LoginBodySchema = z.object({
    username: z.string().max(200),
    password: z.string().max(200)
});

const DeleteAccountBodySchema = z.object({
    password: z.string().min(1).max(200)
});

const RegisterBodySchema = z.object({
    username: z.string().max(200),
    password: z.string().max(200),
    // Leer gilt wie nicht angegeben, sonst scheitert die Registrierung an einem leeren Feld.
    email: z
        .string()
        .max(320)
        .optional()
        .transform((value) => (value?.trim() ? value : undefined))
});

export async function authRoutes(app: FastifyInstance) {
    app.post("/api/auth/register", async (request, reply) => {
        try {
            const body = RegisterBodySchema.parse(request.body);

            const user = await createAppUser({
                username: body.username,
                password: body.password,
                email: body.email
            });

            const accessToken = createAccessToken(user);

            return {
                data: {
                    user,
                    accessToken
                }
            };
        } catch (error) {
            if (error instanceof UsernameAlreadyExistsError) {
                return reply.code(409).send({
                    error: {
                        code: "USERNAME_EXISTS",
                        message: "Dieser Benutzername ist bereits vergeben."
                    }
                });
            }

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

    app.post("/api/auth/login", async (request, reply) => {
        try {
            const body = LoginBodySchema.parse(request.body);

            const user = await verifyAppUserLogin({
                username: body.username,
                password: body.password
            });

            const accessToken = createAccessToken(user);

            return {
                data: {
                    user,
                    accessToken
                }
            };
        } catch (error) {
            if (error instanceof InvalidCredentialsError) {
                return reply.code(401).send({
                    error: {
                        code: "INVALID_CREDENTIALS",
                        message: "Benutzername oder Passwort ist falsch."
                    }
                });
            }

            request.log.error(error);
            return handleApiError(error, reply);
        }
    });

    app.get("/api/auth/me", async (request, reply) => {
        try {
            const userId = getRequiredAppUserId(request);

            return {
                data: {
                    user: request.appUser ?? {
                        id: userId,
                        username: userId
                    }
                }
            };
        } catch (error) {
            request.log.error(error);
            return handleApiError(error, reply);
        }
    });

    // Konto endgültig löschen. Das Passwort muss noch einmal stimmen, ein gestohlenes Token reicht nicht.
    app.delete("/api/auth/me", async (request, reply) => {
        try {
            const userId = getRequiredAppUserId(request);
            const body = DeleteAccountBodySchema.parse(request.body);

            await verifyAppUserLogin({
                username: request.appUser?.username ?? userId,
                password: body.password
            });

            await deleteAccount(userId);

            return { data: { deleted: true } };
        } catch (error) {
            if (error instanceof InvalidCredentialsError) {
                return reply.code(401).send({
                    error: {
                        code: "INVALID_CREDENTIALS",
                        message: "Das Passwort ist falsch."
                    }
                });
            }

            request.log.error(error);
            return handleApiError(error, reply);
        }
    });
}

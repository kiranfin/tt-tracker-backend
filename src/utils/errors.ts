import type { FastifyReply } from "fastify";
import { ZodError } from "zod";
import { AppUserRequiredError, InvalidAppUserError } from "../appUser.js";
import {
    MyttAccountRequiredError,
    MyttSessionExpiredError
} from "../myttSessionStore.js";
import {
    LocalRateLimitError,
    RelayRequiredError,
    RelayThrottledError,
    UpstreamChallengeError,
    UpstreamDisabledError,
    UpstreamError,
    UpstreamFormatError,
    UpstreamRateLimitError
} from "../upstream/errors.js";
import {
    SharedPlayerNotFoundError,
    SnapshotInvalidError,
    SnapshotNotSharingError,
    SnapshotPlayerMismatchError,
    SnapshotThrottledError,
    SnapshotTooLargeError
} from "../snapshotErrors.js";
import { StoreUnavailableError } from "../store/grantStore.js";
import { InvalidTokenError } from "../authToken.js";
import {
    InvalidEmailError,
    InvalidUsernameError,
    MIN_PASSWORD_LENGTH,
    PasswordTooShortError,
    UserNotFoundError
} from "../authStore.js";
import { AccountStoreError } from "../jsonStore.js";

const UPSTREAM_UNAVAILABLE_MESSAGE =
    "myTischtennis hat gerade eine Störung und liefert diese Daten nicht. Bitte später erneut versuchen.";

const UPSTREAM_BLOCKED_MESSAGE =
    "myTischtennis sperrt den Zugriff des Servers gerade (Verifizierung). Es werden vorerst nur gespeicherte Daten geliefert.";

/** 400 mit dem einheitlichen Fehlerformat. */
export function sendInvalidInput(reply: FastifyReply, message: string) {
    return reply.code(400).send({
        error: {
            code: "INVALID_INPUT",
            message
        }
    });
}

export function handleApiError(error: unknown, reply: FastifyReply) {
    // Vor ZodError: ein geändertes Format bei myTischtennis ist kein Fehler des Clients.
    if (error instanceof UpstreamFormatError) {
        return reply.code(502).send({
            error: {
                code: "UPSTREAM_FORMAT_CHANGED",
                message:
                    "myTischtennis hat das Datenformat geändert. Daten können gerade nicht gelesen werden."
            }
        });
    }

    if (error instanceof ZodError) {
        return reply.code(400).send({
            error: {
                code: "INVALID_INPUT",
                message: "Ungültige Eingabe.",
                details: error.flatten()
            }
        });
    }

    // Eingaben bei Registrierung und E-Mail Änderung: jede Ursache hat einen eigenen Code, die App zeigt dazu
    // einen eigenen Text. Vorher kam hier ein ungefangener Error und damit ein 500.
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

    // Die Konten Datei ist nicht les- oder schreibbar. Das ist ein Serverproblem, die Eingabe ist in Ordnung.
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

    if (error instanceof SnapshotThrottledError) {
        const retryAfterSeconds = Math.ceil(error.retryAfterMs / 1000);

        reply.header("Retry-After", String(retryAfterSeconds));

        return reply.code(429).send({
            error: {
                code: "SNAPSHOT_THROTTLED",
                message: "Es wurde gerade erst ein Snapshot hochgeladen.",
                retryAfterSeconds
            }
        });
    }

    if (error instanceof SnapshotNotSharingError) {
        return reply.code(409).send({
            error: {
                code: "NOT_SHARING",
                message: "Es gibt keine aktive Freigabe, deshalb wird nichts gespeichert."
            }
        });
    }

    if (error instanceof SnapshotPlayerMismatchError) {
        return reply.code(409).send({
            error: {
                code: "PLAYER_MISMATCH",
                message: "Der Snapshot gehört zu einem anderen Spieler als dem hinterlegten.",
                registeredNuid: error.registeredNuid
            }
        });
    }

    if (error instanceof SnapshotInvalidError) {
        return reply.code(400).send({
            error: {
                code: "INVALID_SNAPSHOT",
                message: "Der Snapshot ist ungültig.",
                details: error.reason
            }
        });
    }

    if (error instanceof SnapshotTooLargeError) {
        return reply.code(413).send({
            error: {
                code: "SNAPSHOT_TOO_LARGE",
                message: "Der Snapshot ist zu groß."
            }
        });
    }

    if (error instanceof SharedPlayerNotFoundError) {
        return reply.code(404).send({
            error: {
                code: "NOT_SHARED",
                message: "Für diesen Spieler wurde nichts mit dir geteilt."
            }
        });
    }

    if (error instanceof StoreUnavailableError) {
        return reply.code(503).send({
            error: {
                code: "STORE_UNAVAILABLE",
                message: "Die Ablage ist gerade nicht verfügbar."
            }
        });
    }

    // Device Relay: die App soll die Daten bei myTischtennis holen. Die Requests hängt der preSerialization Hook an.
    if (error instanceof RelayRequiredError) {
        return reply.code(409).send({
            error: {
                code: "RELAY_REQUIRED",
                message: "Diese Daten müssen vom Gerät bei myTischtennis abgerufen werden."
            }
        });
    }

    if (error instanceof RelayThrottledError) {
        return reply.code(429).send({
            error: {
                code: "RELAY_THROTTLED",
                message: "Zu viele Uploads von diesem Gerät."
            }
        });
    }

    // Challenge: myTischtennis hat die Server IP auf /verify umgeleitet, kein Rate Limit.
    if (
        error instanceof UpstreamChallengeError ||
        (error instanceof LocalRateLimitError && error.reason === "upstream_challenge")
    ) {
        const retryAfterSeconds =
            error instanceof LocalRateLimitError ? Math.ceil(error.retryAfterMs / 1000) : undefined;

        if (retryAfterSeconds !== undefined) {
            reply.header("Retry-After", String(retryAfterSeconds));
        }

        return reply.code(503).send({
            error: {
                code: "UPSTREAM_BLOCKED",
                message: UPSTREAM_BLOCKED_MESSAGE,
                ...(retryAfterSeconds !== undefined ? { retryAfterSeconds } : {})
            }
        });
    }

    if (error instanceof LocalRateLimitError && error.reason === "upstream_unavailable") {
        const retryAfterSeconds = Math.ceil(error.retryAfterMs / 1000);

        reply.header("Retry-After", String(retryAfterSeconds));

        return reply.code(503).send({
            error: {
                code: "UPSTREAM_UNAVAILABLE",
                message: UPSTREAM_UNAVAILABLE_MESSAGE,
                retryAfterSeconds
            }
        });
    }

    if (error instanceof LocalRateLimitError) {
        const retryAfterSeconds = Math.ceil(error.retryAfterMs / 1000);
        const retryAfterMinutes = Math.ceil(retryAfterSeconds / 60);
        const retryAt = new Date(Date.now() + error.retryAfterMs).toISOString();

        reply.header("Retry-After", String(retryAfterSeconds));

        // Breaker offen: myTischtennis selbst hat gebremst, nicht das eigene Backend.
        const message =
            error.reason === "breaker_open"
                ? "myTischtennis ist gerade rate-limited. Bitte später erneut versuchen."
                : error.reason === "kind_budget_exhausted"
                  ? "Live Stände sind gerade gedrosselt. Bitte in Kürze erneut versuchen."
                  : retryAfterMinutes <= 1
                    ? "Das eigene Backend hat das gesetzte Anfrage-Limit erreicht. Bitte in etwa 1 Minute erneut versuchen."
                    : `Das eigene Backend hat das gesetzte Anfrage-Limit erreicht. Bitte in etwa ${retryAfterMinutes} Minuten erneut versuchen.`;

        return reply.code(429).send({
            error: {
                code: "RATE_LIMITED",
                message,
                retryAfterSeconds,
                retryAfterMinutes,
                retryAt,
                // Die App pausiert bei einer gekappten Datenart nur diese, nicht alle Abrufe.
                reason: error.reason
            }
        });
    }

    if (error instanceof UpstreamRateLimitError) {
        return reply.code(429).send({
            error: {
                code: "RATE_LIMITED",
                message:
                    "myTischtennis ist gerade rate-limited. Bitte später erneut versuchen."
            }
        });
    }

    if (error instanceof UpstreamDisabledError) {
        return reply.code(503).send({
            error: {
                code: "UPSTREAM_DISABLED",
                message: "Externe Datenquelle ist aktuell deaktiviert."
            }
        });
    }

    // Timeout, Netzwerk oder Störung bei myTischtennis (5xx, Datenbank weg).
    if (error instanceof UpstreamError && (error.status === undefined || error.status >= 500)) {
        return reply.code(503).send({
            error: {
                code: "UPSTREAM_UNAVAILABLE",
                message: UPSTREAM_UNAVAILABLE_MESSAGE,
                details: error.message
            }
        });
    }

    if (error instanceof UpstreamError) {
        return reply.code(502).send({
            error: {
                code: "UPSTREAM_ERROR",
                message: error.message
            }
        });
    }

    return reply.code(500).send({
        error: {
            code: "INTERNAL_ERROR",
            message: "Unerwarteter Serverfehler."
        }
    });
}
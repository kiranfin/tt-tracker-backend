// Ein Mapper für Fehler von pg (und PGlite), damit die Stores nicht jeder eigene Codes prüfen.

type ErrorLike = { code?: unknown; constraint?: unknown; message?: unknown; cause?: unknown };

const NETWORK_CODES = new Set([
    "ECONNREFUSED",
    "ECONNRESET",
    "ECONNABORTED",
    "ETIMEDOUT",
    "ENOTFOUND",
    "EAI_AGAIN",
    "EPIPE",
    "EHOSTUNREACH",
    "ENETUNREACH"
]);

// 57P01 admin_shutdown, 57P02 crash_shutdown, 57P03 cannot_connect_now (Start oder Recovery),
// 53300 too_many_connections, 53200 out_of_memory.
const SERVER_DOWN_STATES = new Set(["57P01", "57P02", "57P03", "53300", "53200"]);

const CONNECTION_MESSAGE =
    /connection terminated|connection error|timeout exceeded when trying to connect|client has encountered a connection error|the database system is (starting up|shutting down)|cannot use a pool after calling end/i;

function asErrorLike(error: unknown): ErrorLike | null {
    return typeof error === "object" && error !== null ? (error as ErrorLike) : null;
}

/** Die DB ist nicht erreichbar oder fährt gerade herunter. Die Abfrage selbst war nicht falsch. */
export function isConnectionError(error: unknown): boolean {
    const e = asErrorLike(error);

    if (!e) {
        return false;
    }

    if (typeof e.code === "string") {
        // Klasse 08: Connection Exception.
        if (NETWORK_CODES.has(e.code) || SERVER_DOWN_STATES.has(e.code) || e.code.startsWith("08")) {
            return true;
        }
    }

    // pg verpackt Verbindungsfehler teils in AggregateError (mehrere Adressen) oder `cause`.
    if (error instanceof AggregateError && error.errors.some(isConnectionError)) {
        return true;
    }

    if (e.cause !== undefined && e.cause !== error && isConnectionError(e.cause)) {
        return true;
    }

    return typeof e.message === "string" && CONNECTION_MESSAGE.test(e.message);
}

/** 23505: Eindeutigkeit verletzt. Mit `constraint` nur dann true, wenn genau dieser Index betroffen ist. */
export function isUniqueViolation(error: unknown, constraint?: string): boolean {
    const e = asErrorLike(error);

    if (!e || e.code !== "23505") {
        return false;
    }

    return constraint === undefined || e.constraint === constraint;
}

/** 23503: Fremdschlüssel verletzt (z.B. Freigabe für einen User, den es nicht gibt). */
export function isForeignKeyViolation(error: unknown): boolean {
    return asErrorLike(error)?.code === "23503";
}

/** Kurzer Text für Status und Logs, ohne Verbindungsdaten oder Passwörter. */
export function describeDbError(error: unknown): string {
    const e = asErrorLike(error);

    if (typeof e?.code === "string" && typeof e.message === "string") {
        return `${e.code}: ${e.message}`.slice(0, 200);
    }

    return (error instanceof Error ? error.message : String(error)).slice(0, 200);
}

/** Die Datenbank ist nicht erreichbar. Die Routen antworten damit 503 STORE_UNAVAILABLE. */
export class StoreUnavailableError extends Error {
    constructor() {
        super("Persistent store is not available");
        this.name = "StoreUnavailableError";
    }
}

/**
 * Führt einen Datenbankzugriff aus und macht aus einem Verbindungsfehler einen StoreUnavailableError.
 * Alle anderen Fehler (falsche Abfrage, verletzte Constraints) laufen unverändert weiter.
 */
export async function guardDb<T>(run: () => Promise<T>): Promise<T> {
    try {
        return await run();
    } catch (error) {
        if (isConnectionError(error)) {
            throw new StoreUnavailableError();
        }

        throw error;
    }
}

/** Die Datenbank mit den Konten ist nicht erreichbar. Die Routen antworten damit 503 ACCOUNT_STORE_UNAVAILABLE. */
export class AccountStoreUnavailableError extends Error {
    constructor() {
        super("Account store is not available");
        this.name = "AccountStoreUnavailableError";
    }
}

/** Wie `guardDb`, nur für Konten und Reset Token (eigener Fehlercode, die App zeigt dazu einen eigenen Text). */
export async function guardAccountDb<T>(run: () => Promise<T>): Promise<T> {
    try {
        return await run();
    } catch (error) {
        if (isConnectionError(error)) {
            throw new AccountStoreUnavailableError();
        }

        throw error;
    }
}

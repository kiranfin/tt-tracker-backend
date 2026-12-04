import { access, constants, mkdir, readFile, rename, writeFile } from "node:fs/promises";
import { dirname } from "node:path";

/**
 * Die JSON Datei mit den Konten (oder Reset Token) lässt sich nicht lesen oder schreiben, zum Beispiel weil der
 * Container keine Schreibrechte auf data/ hat. Das ist ein Fehler des Servers, nicht der Eingabe.
 */
export class AccountStoreError extends Error {
    constructor(
        readonly operation: "read" | "write",
        readonly file: string,
        readonly reason: string
    ) {
        super(`Account store ${operation} failed for ${file}: ${reason}`);
        this.name = "AccountStoreError";
    }
}

function errorCode(error: unknown): string {
    const code = (error as { code?: unknown } | null)?.code;

    return typeof code === "string" ? code : error instanceof Error ? error.message : String(error);
}

/**
 * Liest eine JSON Datei. Fehlt sie, gilt das als leer (erster Start). Jeder andere Fehler (keine Leserechte,
 * kaputtes JSON) wirft, damit ein folgender Schreibvorgang die vorhandenen Daten nicht mit einem leeren Stand
 * überschreibt.
 */
export async function readJsonFile<T>(file: string, empty: T): Promise<T> {
    let raw: string;

    try {
        raw = await readFile(file, "utf8");
    } catch (error) {
        if ((error as { code?: unknown } | null)?.code === "ENOENT") {
            return empty;
        }

        throw new AccountStoreError("read", file, errorCode(error));
    }

    if (raw.trim() === "") {
        return empty;
    }

    try {
        return JSON.parse(raw) as T;
    } catch {
        throw new AccountStoreError("read", file, "invalid JSON");
    }
}

/** Schreibt erst in eine Nebendatei und benennt sie um, ein Absturz mittendrin lässt die alte Datei heil. */
export async function writeJsonFile(file: string, data: unknown): Promise<void> {
    const temporary = `${file}.${process.pid}.tmp`;

    try {
        await mkdir(dirname(file), { recursive: true, mode: 0o700 });
        await writeFile(temporary, JSON.stringify(data, null, 2), { mode: 0o600 });
        await rename(temporary, file);
    } catch (error) {
        throw new AccountStoreError("write", file, errorCode(error));
    }
}

/** Prüft, ob der Ordner der Datei beschreibbar ist (Docker Volume mit falschem Besitzer ist der übliche Fall). */
export async function checkWritableDirectory(file: string): Promise<{ ok: boolean; reason: string | null }> {
    const directory = dirname(file);

    try {
        await mkdir(directory, { recursive: true, mode: 0o700 });
        await access(directory, constants.R_OK | constants.W_OK);

        return { ok: true, reason: null };
    } catch (error) {
        return { ok: false, reason: errorCode(error) };
    }
}

/** Reiht Lese-ändere-schreibe Abläufe hintereinander, damit zwei gleichzeitige Anfragen sich nichts überschreiben. */
export function createLock() {
    let tail: Promise<unknown> = Promise.resolve();

    return function withLock<T>(task: () => Promise<T>): Promise<T> {
        const run = tail.then(task, task);

        tail = run.catch(() => undefined);

        return run;
    };
}

import { access, constants, mkdir, readFile, rename, writeFile } from "node:fs/promises";
import { dirname } from "node:path";

/**
 * The JSON file with the accounts (or reset tokens) cannot be read or written, for example because the
 * container has no write permission on data/. This is a server error, not an input error.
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
 * Reads a JSON file. If it is missing it counts as empty (first start). Any other error (no read permission,
 * broken JSON) throws, so a following write does not overwrite the existing data with an empty state.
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

/** Writes to a side file first and renames it, so a crash in between leaves the old file intact. */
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

/** Checks whether the folder of the file is writable (a Docker volume with the wrong owner is the usual case). */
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

/** Queues read-modify-write flows one after another so two simultaneous requests do not overwrite each other. */
export function createLock() {
    let tail: Promise<unknown> = Promise.resolve();

    return function withLock<T>(task: () => Promise<T>): Promise<T> {
        const run = tail.then(task, task);

        tail = run.catch(() => undefined);

        return run;
    };
}

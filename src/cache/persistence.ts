import { getDb } from "../db/client.js";
import type { ResilientCache } from "./resilientCache.js";
import type { CacheEntry } from "./types.js";

const BATCH_SIZE = 500;

// jsonb nimmt kein NUL Zeichen an, in Seiten Texten kann eines stecken.
function toJson(entry: CacheEntry) {
    return JSON.stringify(entry).replaceAll("\\u0000", "");
}

/**
 * Sichert den Cache in die Tabelle cache_entries: alte Zeilen löschen und alle Einträge neu schreiben, in einer
 * Transaktion (bei einem Fehler bleibt der alte Stand). Nur wenn sich etwas geändert hat.
 *
 * Den Änderungszähler merken wir vor dem Lesen der Einträge. Ändert sich der Cache während des Schreibens,
 * bleibt er "ungesichert" und der nächste Lauf sichert ihn erneut.
 */
export async function saveCacheToDb(cache: ResilientCache): Promise<void> {
    if (!cache.hasUnsavedChanges) {
        return;
    }

    const changeCount = cache.changeCount;
    const entries = cache.snapshot();

    await getDb()
        .transaction()
        .execute(async (trx) => {
            await trx.deleteFrom("cache_entries").execute();

            for (let index = 0; index < entries.length; index += BATCH_SIZE) {
                await trx
                    .insertInto("cache_entries")
                    .values(
                        entries.slice(index, index + BATCH_SIZE).map(([key, entry]) => ({
                            key,
                            entry: toJson(entry)
                        }))
                    )
                    .execute();
            }
        });

    cache.markSaved(changeCount);
}

function isCacheEntry(entry: unknown): entry is CacheEntry {
    const candidate = entry as Partial<CacheEntry> | null;

    return typeof candidate?.fetchedAt === "number" && typeof candidate.expiresAt === "number";
}

export async function loadCacheFromDb(cache: ResilientCache): Promise<void> {
    const rows = await getDb().selectFrom("cache_entries").select(["key", "entry"]).execute();

    cache.restore(rows.filter((row) => isCacheEntry(row.entry)).map((row) => [row.key, row.entry as CacheEntry]));
}

/**
 * Strukturiertes Log: eine JSON Zeile pro Ereignis nach stdout (`docker compose logs`). Docker dreht die Logs
 * selbst weiter (json-file, max-size), das Backend schreibt keine Datei.
 */
export async function writeJsonLog(type: string, data: Record<string, unknown>): Promise<void> {
    process.stdout.write(
        JSON.stringify({
            timestamp: new Date().toISOString(),
            type,
            ...data
        }) + "\n"
    );
}

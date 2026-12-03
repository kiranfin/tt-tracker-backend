/**
 * Rechnung für den Ausschnitt "Meine Platzierung" der Andro Rangliste. Reine Funktionen ohne Abrufe, damit sie
 * sich testen lassen. Der Service (services/androRanking.ts) holt nur, was diese Rechnung verlangt.
 *
 * Hintergrund: myTT zeigt ohne Login höchstens 300 Zeilen pro Filter und liefert sie in Abrufen zu 100.
 * Wer denselben Q-TTR hat, bekommt fortlaufende Plätze. Die Gruppe mit `ttr-range = q;q` (Deutsche, gewähltes
 * Geschlecht) ist darum klein genug, um die Nachbarn eines Spielers zu finden: Die erste Zeile verrät den
 * Startplatz der Gruppe, der eigene Platz daraus die Position in der Gruppe.
 */

/** Zeilen oberhalb und unterhalb der eigenen, die der Ausschnitt zeigen soll. */
export const PLACEMENT_RADIUS = 3;

/** Zeilen pro Abruf bei myTT. */
export const CHUNK_SIZE = 100;

/** Mehr Zeilen zeigt myTT ohne Login nicht. Eine Gruppe in dieser Größe ist vermutlich abgeschnitten. */
export const MAX_RANKING_ROWS = 300;

/** Obergrenze für Abrufe pro Ausschnitt (alle gecacht). */
export const MAX_PLACEMENT_REQUESTS = 3;

/** Plätze eines Geschlechts zählen getrennt (`germanSexRank`), ohne Filter zählt `germanRank`. */
export type PlacementGender = "all" | "male" | "female";

type RankedRow = {
    national_rank?: number | string | null;
    german_sex_rank?: number | string | null;
};

function toNumber(value: unknown): number | null {
    if (typeof value === "number" && Number.isFinite(value)) {
        return value;
    }

    if (typeof value === "string" && value.trim() !== "" && Number.isFinite(Number(value))) {
        return Number(value);
    }

    return null;
}

/** Der Platz einer Zeile in der Wertung des Filters: Deutschland gesamt oder nach Geschlecht. */
export function placementRankOf(row: RankedRow, gender: PlacementGender): number | null {
    return toNumber(gender === "all" ? row.national_rank : row.german_sex_rank);
}

/** Zeilen, die myTT in einer Gruppe zeigt (die Antwort nennt Gesamtzahl und Deckel). */
export function reachableRows(total: number, maxRows: number | null): number {
    return maxRows !== null && maxRows > 0 ? Math.min(total, maxRows) : total;
}

/** Die Gruppe reicht bis an den Deckel: dahinter können weitere Zeilen liegen, die nicht zu sehen sind. */
export function isCappedGroup(rows: number): boolean {
    return rows >= MAX_RANKING_ROWS;
}

/**
 * Position des Spielers in seiner Gruppe (1 = erste Zeile), geschätzt aus den Plätzen. Die Plätze haben
 * kleine Lücken, die echte Position kann also etwas niedriger sein. Der Service prüft nach dem Abruf nach
 * und geht bei Bedarf einen Abruf weiter.
 */
export function estimatePosition(ownRank: number, groupStartRank: number): number {
    return ownRank - groupStartRank + 1;
}

export function chunkOfPosition(position: number): number {
    return Math.max(1, Math.ceil(position / CHUNK_SIZE));
}

export function chunkCountOf(rows: number): number {
    return Math.max(1, Math.ceil(rows / CHUNK_SIZE));
}

/**
 * Welche Abrufe der Gruppe den Ausschnitt abdecken. Der Abruf mit dem Spieler steht vorn (er ist
 * Pflicht), ein zweiter kommt nur dazu, wenn der Ausschnitt eine Abruf Grenze überschreitet.
 */
export function planGroupChunks(position: number, rows: number, radius = PLACEMENT_RADIUS) {
    const clamped = Math.min(Math.max(position, 1), Math.max(rows, 1));
    const from = Math.max(1, clamped - radius);
    const to = Math.min(Math.max(rows, 1), clamped + radius);
    const own = chunkOfPosition(clamped);

    const others = [chunkOfPosition(from), chunkOfPosition(to)].filter((chunk) => chunk !== own);

    return { from, to, own, chunks: [own, ...new Set(others)] };
}

/**
 * Wie viele Zeilen oberhalb und unterhalb am Rand der Gruppe fehlen. Diese Zeilen stehen in der
 * Nachbargruppe (Q-TTR + 1 oberhalb, Q-TTR - 1 unterhalb). Hängt die Gruppe am Deckel, fehlt unten
 * nichts Auffindbares: ihr Ende ist nicht zu sehen und die nächste Gruppe schließt nicht an.
 */
export function neighbourShortfall(params: {
    position: number;
    rows: number;
    capped: boolean;
    radius?: number;
}) {
    const radius = params.radius ?? PLACEMENT_RADIUS;
    const above = Math.max(0, radius - (params.position - 1));
    const below = params.capped ? 0 : Math.max(0, radius - (params.rows - params.position));

    return { above, below };
}

/** Der Abruf, in dem der Spieler wahrscheinlicher steht, wenn er im geholten nicht war. Sonst null. */
export function chunkToTryNext(params: {
    // Plätze der Zeilen des geholten Abrufs in dessen Reihenfolge (null: ohne Platz).
    ranks: Array<number | null>;
    ownRank: number;
    chunk: number;
    chunkCount: number;
}): number | null {
    const known = params.ranks.filter((rank): rank is number => rank !== null);

    if (known.length === 0) {
        return null;
    }

    if (params.ownRank < Math.min(...known) && params.chunk > 1) {
        return params.chunk - 1;
    }

    if (params.ownRank > Math.max(...known) && params.chunk < params.chunkCount) {
        return params.chunk + 1;
    }

    return null;
}

/**
 * Schneidet den Ausschnitt aus den geholten Zeilen der Gruppe (nach Position sortiert, auch mit Lücken
 * zwischen Abrufen). Gibt nur zusammenhängende Zeilen um die eigene zurück.
 */
export function sliceWindow<T extends { position?: number | string | null }>(
    rows: T[],
    selfPosition: number,
    radius = PLACEMENT_RADIUS
): T[] {
    return rows.filter((row) => {
        const position = toNumber(row.position);

        return position !== null && position >= selfPosition - radius && position <= selfPosition + radius;
    });
}

import type { ClubPlayer } from "../schemas.js";
import { asNullableNumber } from "./values.js";

export type PlayerRatingSource = "public" | "estimated" | "official";

export type PlayerRating = {
    value: number;
    source: PlayerRatingSource;
    /** Zeitpunkt, zu dem der Wert von myTischtennis geladen wurde. */
    asOf: string;
};

/** "NU485630", "nu485630" und "485630" bezeichnen denselben Spieler. */
export function normalizePlayerId(value: string | null | undefined) {
    const id = value?.trim().toUpperCase() ?? "";

    return id.startsWith("NU") ? id.slice(2) : id;
}

export function findPlayerInClubList(players: ClubPlayer[], nuid: string) {
    const wanted = normalizePlayerId(nuid);

    if (!wanted) {
        return null;
    }

    return (
        players.find(
            (player) =>
                normalizePlayerId(player.person_id) === wanted ||
                normalizePlayerId(player.internal_id) === wanted
        ) ?? null
    );
}

export function toPublicRating(
    player: ClubPlayer,
    asOf: string
): PlayerRating | null {
    const value = asNullableNumber(player.ttr);

    if (value === null) {
        return null;
    }

    return { value, source: "public", asOf };
}

/** Plätze eines Spielers aus derselben Zeile der Vereinsliste, ohne weiteren Abruf. */
export type PublicRanks = {
    // "m", "w" oder null: Welche Wertung `germanyGender` meint.
    gender: string | null;
    world: number | null;
    germany: number | null;
    germanyGender: number | null;
    club: number | null;
    // Spieler in der Vereinsliste, für "Platz 3 von 41".
    clubSize: number;
};

export function toPublicRanks(player: ClubPlayer, clubSize: number): PublicRanks {
    return {
        gender: player.gender ?? null,
        world: asNullableNumber(player.global_rank),
        germany: asNullableNumber(player.national_rank),
        germanyGender: asNullableNumber(player.german_sex_rank),
        club: asNullableNumber(player.club_rank),
        clubSize
    };
}

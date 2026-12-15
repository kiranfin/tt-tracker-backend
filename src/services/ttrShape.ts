import type { PlayerTtrHistoryResponse, PlayerTtrResponse } from "../schemas.js";
import { asNullableNumber } from "../mytt/values.js";

/** True when the raw myTischtennis response carries an `error` field. */
export function hasAuthError(response: { error?: unknown }) {
    return response.error !== null && response.error !== undefined;
}

/** The shape in which the app gets current TTR and timeline (from the raw myTischtennis response). */
export function toTtrData(nuid: string, raw: PlayerTtrResponse) {
    return {
        nuid,
        available: !hasAuthError(raw) && raw.ttr != null,
        ttr: raw.ttr ?? null,
        error: raw.error ?? null
    };
}

export function toTtrHistoryData(nuid: string, raw: PlayerTtrHistoryResponse) {
    return {
        nuid,
        available: !hasAuthError(raw),
        ttr: raw.ttr ?? null,
        qttr: raw.vq_ttr ?? asNullableNumber(raw.ttr_last_fixed),
        qttrDate: raw.ttr_last_fixed_date ?? null,
        maxTtr: raw.max_ttr ?? null,
        ttrDate: raw.ttr_date ?? null,
        maxTtrDate: raw.max_ttr_date ?? null,
        clubName: raw.club_name ?? null,
        personName: raw.person_name ?? null,
        events: raw.event ?? [],
        error: raw.error ?? null
    };
}

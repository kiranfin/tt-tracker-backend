import { deleteAppUser } from "../authStore.js";

/**
 * Löscht ein Konto mit allem, was daran hängt. Eine einzige Anweisung: Freigaben (gegebene und erhaltene),
 * geteilter Stand und offene Reset Links verschwinden per ON DELETE CASCADE mit der Zeile des Users.
 * Gibt false zurück, wenn es das Konto nicht gibt.
 */
export function deleteAccount(userId: string): Promise<boolean> {
    return deleteAppUser(userId);
}

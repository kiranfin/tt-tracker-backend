import { deleteAppUser } from "../authStore.js";
import { deleteResetTokensForUser } from "../passwordResetStore.js";
import { StoreUnavailableError } from "../db/errors.js";
import { deleteGrantsForUser } from "../store/grantStore.js";
import { deleteSnapshot } from "../store/snapshotStore.js";

/**
 * Löscht ein Konto mit allem, was daran hängt: Freigaben (gegebene und erhaltene), geteilter Stand,
 * offene Reset Links und zuletzt das Konto selbst.
 */
export async function deleteAccount(userId: string): Promise<boolean> {
    await deleteGrantsForUser(userId);

    try {
        await deleteSnapshot(userId);
    } catch (error) {
        // Ohne Ablage gibt es keinen geteilten Stand.
        if (!(error instanceof StoreUnavailableError)) {
            throw error;
        }
    }

    await deleteResetTokensForUser(userId);

    return deleteAppUser(userId);
}

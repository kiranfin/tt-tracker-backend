import { deleteAppUser } from "../authStore.js";
import { deleteResetTokensForUser } from "../passwordResetStore.js";
import { deleteGrantsForUser, StoreUnavailableError } from "../store/grantStore.js";
import { deleteSnapshot } from "../store/snapshotStore.js";

/**
 * Löscht ein Konto mit allem, was daran hängt: Freigaben (gegebene und erhaltene), geteilter Stand,
 * offene Reset Links und zuletzt das Konto selbst.
 */
export async function deleteAccount(userId: string): Promise<boolean> {
    deleteGrantsForUser(userId);

    try {
        deleteSnapshot(userId);
    } catch (error) {
        // Ohne Ablage gibt es keinen geteilten Stand.
        if (!(error instanceof StoreUnavailableError)) {
            throw error;
        }
    }

    await deleteResetTokensForUser(userId);

    return deleteAppUser(userId);
}

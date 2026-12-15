import { deleteAppUser } from "../authStore.js";
import { deleteMyttDataForUser } from "../myttSessionStore.js";
import { deleteResetTokensForUser } from "../passwordResetStore.js";
import { deleteGrantsForUser, StoreUnavailableError } from "../store/grantStore.js";
import { deleteSnapshot } from "../store/snapshotStore.js";

/**
 * Deletes an account with everything attached to it: cookie and old grants from the session file, grants
 * (given and received), shared state, open reset links and finally the account itself. The order matters: the
 * session file first, otherwise it imports old grants into the store again.
 */
export async function deleteAccount(userId: string): Promise<boolean> {
    await deleteMyttDataForUser(userId);
    deleteGrantsForUser(userId);

    try {
        deleteSnapshot(userId);
    } catch (error) {
        // Without a store there is no shared state.
        if (!(error instanceof StoreUnavailableError)) {
            throw error;
        }
    }

    await deleteResetTokensForUser(userId);

    return deleteAppUser(userId);
}

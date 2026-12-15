import { deleteAppUser } from "../authStore.js";

/**
 * Deletes an account with everything attached to it. A single statement: grants (given and received), shared
 * state and open reset links disappear through ON DELETE CASCADE with the row of the user.
 * Returns false when the account does not exist.
 */
export function deleteAccount(userId: string): Promise<boolean> {
    return deleteAppUser(userId);
}

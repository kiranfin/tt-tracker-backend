import { AsyncLocalStorage } from "node:async_hooks";
import type { LoadOrigin } from "./types.js";

const currentLoad = new AsyncLocalStorage<{ origin: LoadOrigin }>();

/**
 * Runs a load and also returns whether it went through a fallback path. This way the fallback code does not
 * have to be passed through every client function up to the cache.
 */
export async function runWithLoadOrigin<T>(
    load: () => Promise<T>
): Promise<{ value: T; origin: LoadOrigin }> {
    const state: { origin: LoadOrigin } = { origin: "upstream" };
    const value = await currentLoad.run(state, load);

    return { value, origin: state.origin };
}

/** Marks that the value of the currently running load did not come from the default path. */
export function markLoadOrigin(origin: LoadOrigin) {
    const state = currentLoad.getStore();

    if (state) {
        state.origin = origin;
    }
}

import { AsyncLocalStorage } from "node:async_hooks";

/**
 * "interactive": a user waits for the answer. "background": preparatory work like the reports of the TTR
 * estimate or the canary probes, which may wait longer.
 */
export type UpstreamPriority = "interactive" | "background";

/*
 * Known limit: if a user request attaches to a running background load through the in-flight dedupe of
 * readThrough, it waits with its priority. This is rare and intended.
 */
const priorityStorage = new AsyncLocalStorage<UpstreamPriority>();

/** Runs `fn` with background priority. All upstream requests in it count as background work. */
export function runInBackground<T>(fn: () => Promise<T>): Promise<T> {
    return priorityStorage.run("background", fn);
}

export function getUpstreamPriority(): UpstreamPriority {
    return priorityStorage.getStore() ?? "interactive";
}

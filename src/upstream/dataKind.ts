import { AsyncLocalStorage } from "node:async_hooks";

/**
 * Which data kind (see policies.ts) triggered an upstream request. The services set it while loading so
 * /debug/status can show what the budget is used for.
 */
const storage = new AsyncLocalStorage<string>();

export function runWithDataKind<T>(kind: string, fn: () => Promise<T>): Promise<T> {
    return storage.run(kind, fn);
}

export function getDataKind(): string | undefined {
    return storage.getStore();
}

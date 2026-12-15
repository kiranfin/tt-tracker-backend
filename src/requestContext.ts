import { AsyncLocalStorage } from "node:async_hooks";
import type { RelayContext } from "./relayTypes.js";

export type RequestContext = {
    requestId: string;
    method: string;
    url: string;
    ip: string;
    userAgent?: string;
    appUserId?: string | null;
    // Set when the app sends the header `x-tt-relay: 1` (device relay).
    relay?: RelayContext;
    // Maximum age of the data from the header `x-tt-max-age`. Only set in the relay branch, never for the
    // server itself.
    maxAgeMs?: number;
};

export const requestContext = new AsyncLocalStorage<RequestContext>();

export function getRequestContext() {
    return requestContext.getStore();
}

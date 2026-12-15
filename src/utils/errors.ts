/** Maps typed errors to HTTP responses in the shared error envelope. */
export { sendInvalidInput, handleApiError } from "./errors/handler.js";
export { mapFormatChange, mapUpstreamError } from "./errors/upstream.js";
export { mapInputAndAccountError } from "./errors/account.js";
export { mapSnapshotError } from "./errors/snapshot.js";

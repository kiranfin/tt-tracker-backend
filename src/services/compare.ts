/** Evaluation and comparison of two players from TTR and history (pure functions, no myTischtennis access). */
export { hasAuthError, errorToResponse } from "./compare/responses.js";
export { buildPlayerSnapshot, buildComparison, buildSummary } from "./compare/comparison.js";
export { buildHeadToHeadStats } from "./compare/headToHead.js";

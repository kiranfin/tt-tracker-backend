/** Canary: probes myTischtennis endpoints and reports format changes. */
export type { ProbeStatus, ProbeResult, CanaryReport, CanaryDeps } from "./runCanary/types.js";
export { diffPaths } from "./runCanary/diff.js";
export { createCanary } from "./runCanary/runner.js";
export { runCanary, getLastCanaryReport, startCanarySchedule } from "./runCanary/schedule.js";

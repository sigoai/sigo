// Perf lane (SIGO-343): wall-clock budgets and per-frame sampling assertions depend on the machine's GPU and CPU.
// Hosted CI runners (3 vCPUs, paravirtual GPU) miss them while the behavior is correct, so they run only with
// SIGO_TEST_PERF=1, locally or on dedicated hardware. Specs keep their functional assertions in a CI variant and
// put the budgets in a perf variant that skips with PERF_LANE_SKIP; the CI skip guard accepts only this reason.
import { test } from "@playwright/test";

export const perfLane = process.env.SIGO_TEST_PERF === "1";

export const PERF_LANE_SKIP =
  "Perf lane: set SIGO_TEST_PERF=1 to assert per-frame and latency budgets (local or dedicated hardware).";

/** Lane variants for a spec: the CI variant always runs; the perf variant adds the budgets and skips outside the perf lane. */
export const LANES = [
  { perf: false, tag: " · functional" },
  { perf: true, tag: " @perf" },
] as const;

/** Call first in a perf variant: skips it unless SIGO_TEST_PERF=1. */
export function requirePerfLane(perf: boolean) {
  test.skip(perf && !perfLane, PERF_LANE_SKIP);
}

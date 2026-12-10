import type { ConformanceReport, ConformanceResult } from "./conformance.ts";

/**
 * Wording of conformance outcomes, shared by `pnpm design:conformance` and the `check:affected` design report so both
 * describe a state the same way.
 */

export const formatPercent = (ratio: number) => `${(ratio * 100).toFixed(2)}%`;

const VERDICTS: Record<ConformanceResult["status"], string> = {
  pass: "pass",
  "over-threshold": "over threshold",
  "missing-implementation": "missing implementation screenshot",
  exception: "exception",
};

/** The verdict of one state and what backs it: the differing share for compared states, the reason otherwise. */
export function describeConformanceResult(result: ConformanceResult): {
  verdict: string;
  detail: string;
} {
  const verdict = VERDICTS[result.status];
  if (result.status === "pass" || result.status === "over-threshold") {
    return {
      verdict,
      detail: `${formatPercent(result.diff?.ratio ?? 0)} differ (threshold ${formatPercent(result.threshold)}) -> ${result.images?.sideBySide ?? ""}`,
    };
  }
  return { verdict, detail: result.reason ?? "" };
}

/** `N state(s): ...` counts of a report summary. */
export function summarizeConformance(summary: ConformanceReport["summary"]): string {
  return `${summary.total} state(s): ${summary.pass} pass, ${summary["over-threshold"]} over threshold, ${summary["missing-implementation"]} missing implementation screenshot, ${summary.exception} exception(s)`;
}

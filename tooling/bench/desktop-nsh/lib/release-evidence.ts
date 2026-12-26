// Public facade for ADR-0093 signed-candidate idle/recovery evidence and release-limit signoff
// (SIGO-1144): strict versioned schemas, verification, and repeated-reference signoff.
import { createHash } from "node:crypto";

import { IDLE_SCENARIO_IDS, type IdleGateLimits } from "./idle-thresholds.ts";
import type { IdleScenarioResult } from "./idle-types.ts";
import {
  desktopIdleReferenceRunnerSchema,
  desktopIdleReleaseEvidenceSchema,
  desktopIdleReleaseLimitsPolicySchema,
  desktopIdleReleaseLimitsSchema,
  formatZodIssues,
  type DesktopIdleReferenceRun,
  type DesktopIdleReferenceRunner,
  type DesktopIdleReleaseEvidence,
  type DesktopIdleReleaseLimitsPolicy,
} from "./release-evidence-schema.ts";
import {
  candidateQualityReasons,
  completenessReasons,
  noiseReasons,
  regressionReasons,
} from "./release-evidence-verify.ts";

export * from "./release-evidence-schema.ts";
export * from "./release-evidence-verify.ts";
export * from "./release-waiver.ts";

export interface ReferenceEvidenceInput {
  readonly evidence: unknown;
  readonly bytes: Uint8Array;
}

interface ObservedWorstValues {
  readonly desktopCpuPercentMeanMax: number;
  readonly hostDaemonCpuPercentMeanMax: number;
  readonly disconnectedIdleDaemonWakeupsPerMinuteMax: number;
  readonly hostDaemonRestartElapsedMsMax: number;
  readonly sleepWakeElapsedMsMax: number;
  readonly coreRestartElapsedMsMax: number;
  readonly activeMultipanePresentP95MsMax: number;
}

function observedWorstValues(evidence: DesktopIdleReleaseEvidence): ObservedWorstValues {
  const value = (id: string): IdleScenarioResult | undefined =>
    evidence.scenarios.find((scenario) => scenario.scenario === id);
  const idleScenarios = evidence.scenarios.filter(
    (scenario) => scenario.scenario !== "active-multipane",
  );
  const maxCpu = (role: "desktop" | "hostDaemon"): number => {
    const values = idleScenarios
      .filter((scenario) => scenario.measurement.roles[role].processCount > 0)
      .map((scenario) => scenario.measurement.roles[role].cpuPercentMean);
    return values.length > 0 ? Math.max(...values) : 0;
  };
  return {
    desktopCpuPercentMeanMax: maxCpu("desktop"),
    hostDaemonCpuPercentMeanMax: maxCpu("hostDaemon"),
    disconnectedIdleDaemonWakeupsPerMinuteMax:
      value("disconnected-idle-host-daemon")?.measurement.roles.hostDaemon.wakeupsPerMinute ?? 0,
    hostDaemonRestartElapsedMsMax: value("host-daemon-restart")?.recovery?.elapsedMs ?? 0,
    sleepWakeElapsedMsMax: value("sleep-wake")?.recovery?.elapsedMs ?? 0,
    coreRestartElapsedMsMax: value("core-restart")?.recovery?.elapsedMs ?? 0,
    activeMultipanePresentP95MsMax: value("active-multipane")?.activeMultipane?.presentP95Ms ?? 0,
  };
}

/** Margin applied to the worst observed reference value before capping at engineering/ADR limits. */
export const REFERENCE_LIMIT_MARGIN = 1.5;

function maxObserved(left: ObservedWorstValues, right: ObservedWorstValues): ObservedWorstValues {
  return {
    desktopCpuPercentMeanMax: Math.max(
      left.desktopCpuPercentMeanMax,
      right.desktopCpuPercentMeanMax,
    ),
    hostDaemonCpuPercentMeanMax: Math.max(
      left.hostDaemonCpuPercentMeanMax,
      right.hostDaemonCpuPercentMeanMax,
    ),
    disconnectedIdleDaemonWakeupsPerMinuteMax: Math.max(
      left.disconnectedIdleDaemonWakeupsPerMinuteMax,
      right.disconnectedIdleDaemonWakeupsPerMinuteMax,
    ),
    hostDaemonRestartElapsedMsMax: Math.max(
      left.hostDaemonRestartElapsedMsMax,
      right.hostDaemonRestartElapsedMsMax,
    ),
    sleepWakeElapsedMsMax: Math.max(left.sleepWakeElapsedMsMax, right.sleepWakeElapsedMsMax),
    coreRestartElapsedMsMax: Math.max(left.coreRestartElapsedMsMax, right.coreRestartElapsedMsMax),
    activeMultipanePresentP95MsMax: Math.max(
      left.activeMultipanePresentP95MsMax,
      right.activeMultipanePresentP95MsMax,
    ),
  };
}

function deriveLimit(observedWorst: number, cap: number, minimum: number, label: string): number {
  if (observedWorst > cap) {
    throw new Error(
      `Reference worst ${label} ${observedWorst} exceeded its engineering/ADR cap ${cap}.`,
    );
  }
  // Ceil to 0.01 while ignoring binary floating-point overshoot (0.2 * 1.5 = 0.30000000000000004).
  const roundedMargin = Math.ceil(observedWorst * REFERENCE_LIMIT_MARGIN * 100 - 1e-9) / 100;
  return Math.min(cap, Math.max(roundedMargin, minimum));
}

export function signOffDesktopIdleReleaseLimits(params: {
  readonly policy: unknown;
  readonly runs: readonly ReferenceEvidenceInput[];
  readonly signedOffAt?: string;
}): DesktopIdleReleaseLimitsPolicy {
  const pending = desktopIdleReleaseLimitsPolicySchema.parse(params.policy);
  if (pending.status !== "pending-reference-signoff") {
    throw new Error("Desktop idle/recovery release limits policy is already signed off.");
  }
  if (params.runs.length < pending.requiredReferenceRuns) {
    throw new Error(
      `Numeric release limits signoff requires at least ${pending.requiredReferenceRuns} reference runs; got ${params.runs.length}.`,
    );
  }
  let referenceRunner: DesktopIdleReferenceRunner | undefined;
  const referenceRuns: DesktopIdleReferenceRun[] = [];
  const evidenceById: Array<{ index: number; evidence: DesktopIdleReleaseEvidence }> = [];
  let worst: ObservedWorstValues | undefined;
  for (const [index, run] of params.runs.entries()) {
    const parsed = desktopIdleReleaseEvidenceSchema.safeParse(run.evidence);
    if (!parsed.success) {
      throw new Error(
        `Reference run ${index + 1} is not valid Desktop idle/recovery evidence: ${formatZodIssues(parsed.error)}.`,
      );
    }
    const evidence = parsed.data;
    const runnerReasons = candidateQualityReasons(evidence);
    if (runnerReasons.length > 0) {
      throw new Error(
        `Reference run ${index + 1} failed fixed-runner checks: ${runnerReasons.join(" ")}`,
      );
    }
    const runner = evidence.candidate.runner;
    if (
      referenceRunner &&
      (runner.machine !== referenceRunner.machine ||
        runner.chip !== referenceRunner.chip ||
        runner.os !== referenceRunner.os ||
        runner.arch !== referenceRunner.arch ||
        runner.hcVersion !== referenceRunner.hcVersion ||
        runner.nodeVersion !== referenceRunner.nodeVersion)
    ) {
      throw new Error(
        `Reference run ${index + 1} was not measured on the same fixed reference runner (${runner.machine}, ${runner.chip}, ${runner.os}).`,
      );
    }
    const firstEvidence = evidenceById[0]?.evidence;
    if (
      firstEvidence &&
      (evidence.candidate.candidateCommit !== firstEvidence.candidate.candidateCommit ||
        evidence.candidate.packageVersion !== firstEvidence.candidate.packageVersion ||
        evidence.candidate.packageDigestSha256 !== firstEvidence.candidate.packageDigestSha256)
    ) {
      throw new Error(
        "Reference runs must bind the same candidate commit, version, and package digest.",
      );
    }
    const completeness = completenessReasons(evidence, IDLE_SCENARIO_IDS, pending);
    if (completeness.length > 0) {
      throw new Error(`Reference run ${index + 1} is incomplete: ${completeness.join(" ")}`);
    }
    const noise = noiseReasons(evidence);
    if (noise.length > 0) {
      throw new Error(
        `Reference run ${index + 1} is noisy; rerun on a quiet reference runner: ${noise.join("; ")}.`,
      );
    }
    const observed = observedWorstValues(evidence);
    worst = worst ? maxObserved(worst, observed) : observed;
    referenceRunner ??= desktopIdleReferenceRunnerSchema.parse(runner);
    evidenceById.push({ index, evidence });
    referenceRuns.push({
      evidenceSha256: createHash("sha256").update(run.bytes).digest("hex"),
      candidateCommit: evidence.candidate.candidateCommit,
      packageVersion: evidence.candidate.packageVersion,
      packageDigestSha256: evidence.candidate.packageDigestSha256,
      recordedAt: evidence.recordedAt,
      steadyDurationSec: evidence.steadyDurationSec,
      recoveryDurationSec: evidence.recoveryDurationSec,
      quietValid: true,
      observed,
    });
  }
  if (!worst) throw new Error("Reference runs did not produce observed values.");
  const targets = pending.engineeringTargets;
  const proposedLimits = desktopIdleReleaseLimitsSchema.parse({
    desktopCpuPercentMean: deriveLimit(
      worst.desktopCpuPercentMeanMax,
      targets.desktopCpuPercentMean,
      0.01,
      "Desktop CPU mean (%)",
    ),
    hostDaemonCpuPercentMean: deriveLimit(
      worst.hostDaemonCpuPercentMeanMax,
      targets.hostDaemonCpuPercentMean,
      0.01,
      "Host daemon CPU mean (%)",
    ),
    disconnectedIdleDaemonWakeupsPerMinute: deriveLimit(
      worst.disconnectedIdleDaemonWakeupsPerMinuteMax,
      1,
      0.01,
      "disconnected idle Host daemon wakeups/min",
    ),
    hostDaemonRestartWorstCaseMs: deriveLimit(
      worst.hostDaemonRestartElapsedMsMax,
      2_000,
      1,
      "Host daemon restart recovery (ms)",
    ),
    sleepWakeRecoveryWorstCaseMs: deriveLimit(
      worst.sleepWakeElapsedMsMax,
      1_500,
      1,
      "sleep/wake recovery (ms)",
    ),
    coreRestartWorstCaseMs: deriveLimit(
      worst.coreRestartElapsedMsMax,
      2_000,
      1,
      "Core restart recovery (ms)",
    ),
    activeMultipanePresentP95Ms: deriveLimit(
      worst.activeMultipanePresentP95MsMax,
      8.3,
      0.01,
      "active multi-pane present p95 (ms)",
    ),
  });
  const limits: IdleGateLimits = {
    desktopCpuPercentMean: proposedLimits.desktopCpuPercentMean,
    hostDaemonCpuPercentMean: proposedLimits.hostDaemonCpuPercentMean,
    disconnectedIdleDaemonWakeupsPerMinute: proposedLimits.disconnectedIdleDaemonWakeupsPerMinute,
    requiredSteadyDurationSec: pending.requiredSteadyDurationSec,
    requiredRecoveryDurationSec: pending.requiredRecoveryDurationSec,
    hostDaemonRestartWorstCaseMs: proposedLimits.hostDaemonRestartWorstCaseMs,
    sleepWakeRecoveryWorstCaseMs: proposedLimits.sleepWakeRecoveryWorstCaseMs,
    coreRestartWorstCaseMs: proposedLimits.coreRestartWorstCaseMs,
    activeMultipanePresentP95Ms: proposedLimits.activeMultipanePresentP95Ms,
  };
  for (const { index, evidence } of evidenceById) {
    const regression = regressionReasons(evidence, limits, IDLE_SCENARIO_IDS);
    if (regression.length > 0) {
      throw new Error(
        `Reference run ${index + 1} did not pass derived release limits: ${regression.join(" ")}`,
      );
    }
  }
  return desktopIdleReleaseLimitsPolicySchema.parse({
    ...pending,
    status: "signed-off",
    releaseLimits: proposedLimits,
    referenceRunner,
    signoff: {
      signedOffAt: params.signedOffAt ?? new Date().toISOString(),
      referenceRuns,
    },
  });
}

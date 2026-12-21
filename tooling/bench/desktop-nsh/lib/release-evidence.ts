// Public facade for ADR-0093 signed-candidate idle/recovery evidence and release-limit signoff
// (SIGO-1144): strict versioned schemas, verification, and repeated-reference signoff.
import { createHash } from "node:crypto";

import { IDLE_SCENARIO_IDS, type IdleGateLimits } from "./idle-thresholds.ts";
import type { IdleScenarioResult } from "./idle-types.ts";
import {
  DEFAULT_DESKTOP_IDLE_RELEASE_LIMITS,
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

export interface ReferenceEvidenceInput {
  readonly evidence: unknown;
  readonly bytes: Uint8Array;
}

function observedWorstValues(evidence: DesktopIdleReleaseEvidence) {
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
  const proposed = desktopIdleReleaseLimitsSchema.parse({
    ...DEFAULT_DESKTOP_IDLE_RELEASE_LIMITS,
    desktopCpuPercentMean: pending.engineeringTargets.desktopCpuPercentMean,
    hostDaemonCpuPercentMean: pending.engineeringTargets.hostDaemonCpuPercentMean,
  });
  const limits: IdleGateLimits = {
    desktopCpuPercentMean: proposed.desktopCpuPercentMean,
    hostDaemonCpuPercentMean: proposed.hostDaemonCpuPercentMean,
    disconnectedIdleDaemonWakeupsPerMinute: proposed.disconnectedIdleDaemonWakeupsPerMinute,
    requiredSteadyDurationSec: pending.requiredSteadyDurationSec,
    hostDaemonRestartWorstCaseMs: proposed.hostDaemonRestartWorstCaseMs,
    sleepWakeRecoveryWorstCaseMs: proposed.sleepWakeRecoveryWorstCaseMs,
    coreRestartWorstCaseMs: proposed.coreRestartWorstCaseMs,
    activeMultipanePresentP95Ms: proposed.activeMultipanePresentP95Ms,
  };
  let referenceRunner: DesktopIdleReferenceRunner | undefined;
  const referenceRuns: DesktopIdleReferenceRun[] = [];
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
        runner.arch !== referenceRunner.arch)
    ) {
      throw new Error(
        `Reference run ${index + 1} was not measured on the same fixed reference runner (${runner.machine}, ${runner.chip}, ${runner.os}).`,
      );
    }
    const first = referenceRuns[0];
    if (
      first &&
      (evidence.candidate.candidateCommit !== first.candidateCommit ||
        evidence.candidate.packageVersion !== first.packageVersion ||
        evidence.candidate.packageDigestSha256 !== first.packageDigestSha256)
    ) {
      throw new Error(
        "Reference runs must bind the same candidate commit, version, and package digest.",
      );
    }
    const completeness = completenessReasons(
      evidence,
      IDLE_SCENARIO_IDS,
      pending.requiredSteadyDurationSec,
    );
    if (completeness.length > 0) {
      throw new Error(`Reference run ${index + 1} is incomplete: ${completeness.join(" ")}`);
    }
    const noise = noiseReasons(evidence);
    if (noise.length > 0) {
      throw new Error(
        `Reference run ${index + 1} is noisy; rerun on a quiet reference runner: ${noise.join("; ")}.`,
      );
    }
    const regression = regressionReasons(evidence, limits, IDLE_SCENARIO_IDS);
    if (regression.length > 0) {
      throw new Error(
        `Reference run ${index + 1} did not pass proposed release limits: ${regression.join(" ")}`,
      );
    }
    referenceRunner ??= desktopIdleReferenceRunnerSchema.parse(runner);
    referenceRuns.push({
      evidenceSha256: createHash("sha256").update(run.bytes).digest("hex"),
      candidateCommit: evidence.candidate.candidateCommit,
      packageVersion: evidence.candidate.packageVersion,
      packageDigestSha256: evidence.candidate.packageDigestSha256,
      recordedAt: evidence.recordedAt,
      steadyDurationSec: evidence.steadyDurationSec,
      quietValid: true,
      observed: observedWorstValues(evidence),
    });
  }
  return desktopIdleReleaseLimitsPolicySchema.parse({
    ...pending,
    status: "signed-off",
    releaseLimits: proposed,
    referenceRunner,
    signoff: {
      signedOffAt: params.signedOffAt ?? new Date().toISOString(),
      referenceRuns,
    },
  });
}

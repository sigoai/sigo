// Verification of ADR-0093 signed-candidate idle/recovery release evidence (SIGO-1144).
import { evaluateGate10, IDLE_SCENARIO_IDS, type IdleGateLimits } from "./idle-thresholds.ts";
import type { CandidateIdentity } from "./idle-types.ts";
import {
  desktopIdleReleaseEvidenceSchema,
  desktopIdleReleaseLimitsPolicySchema,
  formatZodIssues,
  type DesktopIdleReleaseEvidence,
  type DesktopIdleReleaseLimitsPolicy,
} from "./release-evidence-schema.ts";

const COMMIT_PATTERN = /^[0-9a-f]{40}$/;
const DIGEST_PATTERN = /^[0-9a-f]{64}$/;

export type DesktopIdleEvidenceState =
  | "ready"
  | "missing-evidence"
  | "invalid-evidence"
  | "invalid-policy"
  | "limits-not-signed-off"
  | "mismatched-candidate"
  | "incomplete-scenarios"
  | "noisy-rerun-required"
  | "regression";

export interface DesktopIdleEvidenceExpected {
  readonly commit: string;
  readonly version: string;
  readonly packageDigestSha256: string;
}

export interface DesktopIdleEvidenceVerification {
  readonly valid: boolean;
  readonly state: DesktopIdleEvidenceState;
  readonly reasons: readonly string[];
}

export type SignedOffReleasePolicy = Extract<
  DesktopIdleReleaseLimitsPolicy,
  { status: "signed-off" }
>;

export function candidateQualityReasons(evidence: DesktopIdleReleaseEvidence): string[] {
  const candidate = evidence.candidate;
  const reasons: string[] = [];
  if (!candidate.commitMatchesRepo) {
    reasons.push("Candidate evidence was not measured at its recorded repository commit.");
  }
  if (candidate.gitDirty) {
    reasons.push("Candidate evidence was measured from a dirty working tree.");
  }
  if (
    candidate.packageDigestSource === "app-bundle" ||
    !candidate.packageDigestExplicit ||
    !DIGEST_PATTERN.test(candidate.packageDigestSha256)
  ) {
    reasons.push(
      "Evidence must bind an explicit release archive digest (--package-archive/--package-digest), not only an app-bundle digest.",
    );
  }
  if (candidate.appMode !== "automation") {
    reasons.push(
      "Gate 10 must measure the automation-feature benchmark app while separately binding the verified signed release package.",
    );
  }
  const signed = candidate.signedPackage;
  if (!signed || !signed.verified) {
    reasons.push(
      "Evidence must bind a verified signed release package (extracted signed Sigo.app, release-manifest.json, exact archive digest, and the signed package's measured Host daemon) alongside the automation benchmark app.",
    );
  } else {
    if (signed.manifestCommit !== candidate.candidateCommit) {
      reasons.push("Verified signed package manifest commit does not match the candidate commit.");
    }
    if (signed.manifestVersion !== candidate.packageVersion) {
      reasons.push("Verified signed package manifest version does not match the package version.");
    }
    if (signed.manifestTag !== `desktop-v${candidate.packageVersion}`) {
      reasons.push("Verified signed package manifest tag does not match the release tag.");
    }
    if (signed.archiveSha256 !== candidate.packageDigestSha256) {
      reasons.push(
        "Verified signed package archive digest does not match the candidate package digest.",
      );
    }
    if (signed.measuredDaemonExecutableDigestSha256 !== signed.daemonExecutableDigestSha256) {
      reasons.push(
        "Measured Host daemon digest does not match the signed package's bundled Host daemon.",
      );
    }
  }
  const runner = candidate.runner;
  if (
    runner.arch !== "arm64" ||
    !runner.machine.startsWith("Mac") ||
    !/^Apple M/i.test(runner.chip) ||
    !runner.os.startsWith("macOS")
  ) {
    reasons.push(
      `Evidence must be measured on a fixed Apple Silicon arm64 macOS runner (got ${runner.machine}, ${runner.chip}, ${runner.os}, ${runner.arch}).`,
    );
  }
  return reasons;
}

function candidateBindingReasons(
  evidence: DesktopIdleReleaseEvidence,
  policy: SignedOffReleasePolicy,
  expected: DesktopIdleEvidenceExpected,
): string[] {
  const reasons = candidateQualityReasons(evidence);
  const candidate: CandidateIdentity = evidence.candidate;
  if (!COMMIT_PATTERN.test(expected.commit) || candidate.candidateCommit !== expected.commit) {
    reasons.push(
      `Candidate commit mismatch: evidence measured ${candidate.candidateCommit}, expected release commit ${expected.commit}.`,
    );
  }
  if (candidate.packageVersion !== expected.version) {
    reasons.push(
      `Package version mismatch: evidence measured ${candidate.packageVersion}, expected ${expected.version}.`,
    );
  }
  if (
    !DIGEST_PATTERN.test(expected.packageDigestSha256) ||
    candidate.packageDigestSha256 !== expected.packageDigestSha256
  ) {
    reasons.push(
      `Package digest mismatch: evidence bound ${candidate.packageDigestSha256}, expected release archive ${expected.packageDigestSha256}.`,
    );
  }
  const runner = candidate.runner;
  const reference = policy.referenceRunner;
  if (
    runner.machine !== reference.machine ||
    runner.chip !== reference.chip ||
    runner.os !== reference.os ||
    runner.arch !== reference.arch
  ) {
    reasons.push(
      `Reference runner mismatch: evidence runner ${runner.machine} (${runner.chip}, ${runner.os}, ${runner.arch}) is not the signed-off reference runner ${reference.machine} (${reference.chip}, ${reference.os}, ${reference.arch}).`,
    );
  }
  return reasons;
}

export function completenessReasons(
  evidence: DesktopIdleReleaseEvidence,
  requiredScenarios: readonly (typeof IDLE_SCENARIO_IDS)[number][],
  required: Pick<
    DesktopIdleReleaseLimitsPolicy,
    "requiredSteadyDurationSec" | "requiredRecoveryDurationSec"
  >,
): string[] {
  const reasons: string[] = [];
  const missingDeclared = requiredScenarios.filter(
    (id) => !evidence.requiredScenarios.includes(id),
  );
  if (missingDeclared.length > 0) {
    reasons.push(
      `Evidence manifest does not declare required ADR-0093 scenarios: ${missingDeclared.join(", ")}.`,
    );
  }
  const seen = new Set<string>();
  for (const scenario of evidence.scenarios) {
    if (seen.has(scenario.scenario)) {
      reasons.push(`Duplicate scenario result: ${scenario.scenario}.`);
    }
    seen.add(scenario.scenario);
  }
  for (const id of requiredScenarios) {
    if (!seen.has(id)) {
      reasons.push(`Missing required ADR-0093 scenario result: ${id}.`);
    }
  }
  if (evidence.steadyDurationSec < required.requiredSteadyDurationSec) {
    reasons.push(
      `Steady window ${evidence.steadyDurationSec}s is shorter than required ${required.requiredSteadyDurationSec}s.`,
    );
  }
  if (evidence.recoveryDurationSec < required.requiredRecoveryDurationSec) {
    reasons.push(
      `Recovery window ${evidence.recoveryDurationSec}s is shorter than required ${required.requiredRecoveryDurationSec}s.`,
    );
  }
  return reasons;
}

export function noiseReasons(evidence: DesktopIdleReleaseEvidence): string[] {
  const reasons: string[] = [];
  if (!evidence.quiet.valid) {
    reasons.push(
      evidence.quiet.violations.length > 0
        ? evidence.quiet.violations.join("; ")
        : "gate quiet rule marked the measurement invalid",
    );
  }
  for (const scenario of evidence.scenarios) {
    const quiet = scenario.measurement.quiet;
    if (!quiet.valid) {
      const detail =
        quiet.violations.length > 0
          ? quiet.violations.join("; ")
          : "quiet rule marked the scenario invalid";
      reasons.push(`${scenario.scenario}: ${detail}`);
    }
  }
  return reasons;
}

export function limitsFromPolicy(policy: SignedOffReleasePolicy): IdleGateLimits {
  return {
    desktopCpuPercentMean: policy.releaseLimits.desktopCpuPercentMean,
    hostDaemonCpuPercentMean: policy.releaseLimits.hostDaemonCpuPercentMean,
    disconnectedIdleDaemonWakeupsPerMinute:
      policy.releaseLimits.disconnectedIdleDaemonWakeupsPerMinute,
    requiredSteadyDurationSec: policy.requiredSteadyDurationSec,
    requiredRecoveryDurationSec: policy.requiredRecoveryDurationSec,
    hostDaemonRestartWorstCaseMs: policy.releaseLimits.hostDaemonRestartWorstCaseMs,
    sleepWakeRecoveryWorstCaseMs: policy.releaseLimits.sleepWakeRecoveryWorstCaseMs,
    coreRestartWorstCaseMs: policy.releaseLimits.coreRestartWorstCaseMs,
    activeMultipanePresentP95Ms: policy.releaseLimits.activeMultipanePresentP95Ms,
  };
}

export function regressionReasons(
  evidence: DesktopIdleReleaseEvidence,
  limits: IdleGateLimits,
  requiredScenarios: readonly (typeof IDLE_SCENARIO_IDS)[number][],
): string[] {
  const evaluation = evaluateGate10({
    scenarios: evidence.scenarios,
    quiet: evidence.quiet,
    requiredScenarios,
    limits,
  });
  const reasons = [...evaluation.reasons];
  if (evidence.verdict !== "pass" || evidence.reasons.length > 0) {
    const detail = evidence.reasons.length > 0 ? `: ${evidence.reasons.join(" | ")}` : "";
    reasons.push(`Recorded Gate 10 verdict was ${evidence.verdict}${detail}.`);
  }
  return [...new Set(reasons)];
}

export function verifyDesktopIdleReleaseEvidence(params: {
  readonly evidence: unknown;
  readonly policy: unknown;
  readonly expected: DesktopIdleEvidenceExpected;
  readonly requiredScenarios?: readonly (typeof IDLE_SCENARIO_IDS)[number][];
}): DesktopIdleEvidenceVerification {
  if (params.evidence === undefined || params.evidence === null) {
    return {
      valid: false,
      state: "missing-evidence",
      reasons: [
        "Desktop idle/recovery release evidence is missing; run Gate 10 on the fixed reference runner and upload its release-evidence.json artifact before publication.",
      ],
    };
  }
  const parsedEvidence = desktopIdleReleaseEvidenceSchema.safeParse(params.evidence);
  if (!parsedEvidence.success) {
    return {
      valid: false,
      state: "invalid-evidence",
      reasons: [
        `Invalid Desktop idle/recovery evidence: ${formatZodIssues(parsedEvidence.error)}.`,
      ],
    };
  }
  const evidence = parsedEvidence.data;
  const parsedPolicy = desktopIdleReleaseLimitsPolicySchema.safeParse(params.policy);
  if (!parsedPolicy.success) {
    return {
      valid: false,
      state: "invalid-policy",
      reasons: [
        `Invalid Desktop idle/recovery release limits policy: ${formatZodIssues(parsedPolicy.error)}.`,
      ],
    };
  }
  const policy = parsedPolicy.data;
  if (policy.status !== "signed-off") {
    return {
      valid: false,
      state: "limits-not-signed-off",
      reasons: [
        "Desktop idle/recovery release limits are not signed off (status pending-reference-signoff). Run repeated controlled reference runs of Gate 10 on the fixed quiet Apple Silicon runner and record the policy signoff before publishing under ADR-0093.",
      ],
    };
  }
  if (policy.signoff.referenceRuns.length < policy.requiredReferenceRuns) {
    return {
      valid: false,
      state: "invalid-policy",
      reasons: [
        `Release limits signoff contains ${policy.signoff.referenceRuns.length} reference run(s), fewer than required ${policy.requiredReferenceRuns}.`,
      ],
    };
  }
  const binding = candidateBindingReasons(evidence, policy, params.expected);
  if (binding.length > 0) {
    return { valid: false, state: "mismatched-candidate", reasons: binding };
  }
  const requiredScenarios = params.requiredScenarios ?? IDLE_SCENARIO_IDS;
  const completeness = completenessReasons(evidence, requiredScenarios, policy);
  if (completeness.length > 0) {
    return { valid: false, state: "incomplete-scenarios", reasons: completeness };
  }
  const noise = noiseReasons(evidence);
  if (noise.length > 0) {
    return {
      valid: false,
      state: "noisy-rerun-required",
      reasons: [
        `Noisy/invalid measurement; rerun Gate 10 on a quiet reference runner (noisy runs are invalid evidence): ${noise.join("; ")}.`,
      ],
    };
  }
  const regression = regressionReasons(evidence, limitsFromPolicy(policy), requiredScenarios);
  if (regression.length > 0) {
    return { valid: false, state: "regression", reasons: regression };
  }
  return { valid: true, state: "ready", reasons: [] };
}

export function assertDesktopIdleReleaseEvidence(params: {
  readonly evidence: unknown;
  readonly policy: unknown;
  readonly expected: DesktopIdleEvidenceExpected;
}): void {
  const result = verifyDesktopIdleReleaseEvidence(params);
  if (!result.valid) {
    throw new Error(
      `Desktop idle/recovery release gate rejected publication (${result.state}):\n- ${result.reasons.join("\n- ")}`,
    );
  }
}

// Strict versioned schemas for ADR-0093 signed-candidate idle/recovery release evidence and
// limits policy (SIGO-1144). Persisted contract: `schemaVersion: 2`
// (2 added the shorter window of the recovery scenarios, ADR-0106; no signed-off version 1 exists).
import { readFileSync } from "node:fs";

import { z } from "zod";

import { IDLE_SCENARIO_IDS } from "./idle-thresholds.ts";
import {
  candidateIdentitySchema,
  gate10ResultSchema,
  idleScenarioIdSchema,
  idleScenarioResultSchema,
  type Gate10Result,
} from "./idle-types.ts";
import { quietMetadataSchema, verdictSchema } from "./metrics-types.ts";

const COMMIT_PATTERN = /^[0-9a-f]{40}$/;
const DIGEST_PATTERN = /^[0-9a-f]{64}$/;
const POLICY_ID = "adr-0093-desktop-idle-release-gate";
const EVIDENCE_KIND = "sigo.desktop.idle-release-evidence";

export const DEFAULT_DESKTOP_IDLE_RELEASE_LIMITS = {
  desktopCpuPercentMean: 1,
  hostDaemonCpuPercentMean: 1,
  disconnectedIdleDaemonWakeupsPerMinute: 1,
  hostDaemonRestartWorstCaseMs: 2_000,
  sleepWakeRecoveryWorstCaseMs: 1_500,
  coreRestartWorstCaseMs: 2_000,
  activeMultipanePresentP95Ms: 8.3,
} as const;

export const desktopIdleReferenceRunnerSchema = z.strictObject({
  machine: z.string().min(1),
  chip: z.string().min(1),
  os: z.string().min(1),
  hcVersion: z.string().min(1),
  nodeVersion: z.string().min(1),
  arch: z.string().min(1),
});
export type DesktopIdleReferenceRunner = z.infer<typeof desktopIdleReferenceRunnerSchema>;

export const desktopIdleReleaseLimitsSchema = z.strictObject({
  desktopCpuPercentMean: z.number().positive(),
  hostDaemonCpuPercentMean: z.number().positive(),
  disconnectedIdleDaemonWakeupsPerMinute: z.number().positive(),
  hostDaemonRestartWorstCaseMs: z.number().positive(),
  sleepWakeRecoveryWorstCaseMs: z.number().positive(),
  coreRestartWorstCaseMs: z.number().positive(),
  activeMultipanePresentP95Ms: z.number().positive(),
});
export type DesktopIdleReleaseLimits = z.infer<typeof desktopIdleReleaseLimitsSchema>;

const engineeringTargetsSchema = z.strictObject({
  desktopCpuPercentMean: z.number().positive().max(1),
  hostDaemonCpuPercentMean: z.number().positive().max(1),
});

const referenceObservedSchema = z.strictObject({
  desktopCpuPercentMeanMax: z.number().nonnegative(),
  hostDaemonCpuPercentMeanMax: z.number().nonnegative(),
  disconnectedIdleDaemonWakeupsPerMinuteMax: z.number().nonnegative(),
  hostDaemonRestartElapsedMsMax: z.number().nonnegative(),
  sleepWakeElapsedMsMax: z.number().nonnegative(),
  coreRestartElapsedMsMax: z.number().nonnegative(),
  activeMultipanePresentP95MsMax: z.number().nonnegative(),
});

export const desktopIdleReferenceRunSchema = z.strictObject({
  evidenceSha256: z.string().regex(DIGEST_PATTERN),
  candidateCommit: z.string().regex(COMMIT_PATTERN),
  packageVersion: z.string().min(1),
  packageDigestSha256: z.string().regex(DIGEST_PATTERN),
  recordedAt: z.string().min(1),
  steadyDurationSec: z.number().positive(),
  recoveryDurationSec: z.number().positive(),
  quietValid: z.literal(true),
  observed: referenceObservedSchema,
});
export type DesktopIdleReferenceRun = z.infer<typeof desktopIdleReferenceRunSchema>;

const policyBaseShape = {
  schemaVersion: z.literal(2),
  policyId: z.literal(POLICY_ID),
  engineeringTargets: engineeringTargetsSchema,
  requiredReferenceRuns: z.number().int().min(2),
  requiredSteadyDurationSec: z.number().int().positive(),
  requiredRecoveryDurationSec: z.number().int().positive(),
};
const pendingPolicySchema = z.strictObject({
  ...policyBaseShape,
  status: z.literal("pending-reference-signoff"),
  releaseLimits: z.null(),
  referenceRunner: z.null(),
  signoff: z.strictObject({
    signedOffAt: z.null(),
    referenceRuns: z.array(desktopIdleReferenceRunSchema).length(0),
  }),
});
const signedOffPolicySchema = z.strictObject({
  ...policyBaseShape,
  status: z.literal("signed-off"),
  releaseLimits: desktopIdleReleaseLimitsSchema,
  referenceRunner: desktopIdleReferenceRunnerSchema,
  signoff: z.strictObject({
    signedOffAt: z.string().min(1),
    referenceRuns: z.array(desktopIdleReferenceRunSchema).min(1),
  }),
});
export const desktopIdleReleaseLimitsPolicySchema = z
  .discriminatedUnion("status", [pendingPolicySchema, signedOffPolicySchema])
  .superRefine((policy, ctx) => {
    if (policy.status !== "signed-off") return;
    const limits = policy.releaseLimits;
    const targets = policy.engineeringTargets;
    const check = (condition: boolean, path: string, message: string): void => {
      if (!condition) ctx.addIssue({ code: "custom", path: ["releaseLimits", path], message });
    };
    check(
      limits.desktopCpuPercentMean <= targets.desktopCpuPercentMean,
      "desktopCpuPercentMean",
      "Signed-off Desktop CPU limit must not exceed its engineering target.",
    );
    check(
      limits.hostDaemonCpuPercentMean <= targets.hostDaemonCpuPercentMean,
      "hostDaemonCpuPercentMean",
      "Signed-off Host daemon CPU limit must not exceed its engineering target.",
    );
    check(
      limits.disconnectedIdleDaemonWakeupsPerMinute <= 1,
      "disconnectedIdleDaemonWakeupsPerMinute",
      "Signed-off wakeup limit must not exceed the ADR-0072 budget of 1/min.",
    );
    check(
      limits.hostDaemonRestartWorstCaseMs <= 2_000,
      "hostDaemonRestartWorstCaseMs",
      "Signed-off Host daemon restart limit must not exceed the ADR-0072 2000 ms budget.",
    );
    check(
      limits.sleepWakeRecoveryWorstCaseMs <= 1_500,
      "sleepWakeRecoveryWorstCaseMs",
      "Signed-off sleep/wake limit must not exceed the ADR-0072 1500 ms budget.",
    );
    check(
      limits.coreRestartWorstCaseMs <= 2_000,
      "coreRestartWorstCaseMs",
      "Signed-off Core restart limit must not exceed the ADR-0072 2000 ms budget.",
    );
    check(
      limits.activeMultipanePresentP95Ms <= 8.3,
      "activeMultipanePresentP95Ms",
      "Signed-off active multi-pane present limit must not exceed the ADR-0087 8.3 ms budget.",
    );
  });
export type DesktopIdleReleaseLimitsPolicy = z.infer<typeof desktopIdleReleaseLimitsPolicySchema>;

export const desktopIdleReleaseEvidenceSchema = z.strictObject({
  schemaVersion: z.literal(2),
  kind: z.literal(EVIDENCE_KIND),
  recordedAt: z.string().min(1),
  candidate: z.strictObject(candidateIdentitySchema.shape),
  steadyDurationSec: z.number().positive(),
  recoveryDurationSec: z.number().positive(),
  warmupSec: z.number().nonnegative(),
  requiredScenarios: z.array(idleScenarioIdSchema),
  scenarios: z.array(idleScenarioResultSchema),
  quiet: quietMetadataSchema,
  verdict: verdictSchema,
  reasons: z.array(z.string()),
});
export type DesktopIdleReleaseEvidence = z.infer<typeof desktopIdleReleaseEvidenceSchema>;

export function formatZodIssues(error: z.ZodError): string {
  return error.issues
    .map((issue) => `${issue.path.join(".") || "<root>"}: ${issue.message}`)
    .join("; ");
}

export function buildDesktopIdleReleaseEvidence(
  gate: Gate10Result,
  recordedAt = new Date().toISOString(),
): DesktopIdleReleaseEvidence {
  const parsed = gate10ResultSchema.parse(gate);
  return desktopIdleReleaseEvidenceSchema.parse({
    schemaVersion: 2,
    kind: EVIDENCE_KIND,
    recordedAt,
    candidate: parsed.candidate,
    steadyDurationSec: parsed.steadyDurationSec,
    recoveryDurationSec: parsed.recoveryDurationSec,
    warmupSec: parsed.warmupSec,
    requiredScenarios: [...IDLE_SCENARIO_IDS],
    scenarios: parsed.scenarios,
    quiet: parsed.quiet,
    verdict: parsed.verdict,
    reasons: parsed.reasons,
  });
}

export function readDesktopIdleReleaseLimitsPolicy(path: string): DesktopIdleReleaseLimitsPolicy {
  return desktopIdleReleaseLimitsPolicySchema.parse(JSON.parse(readFileSync(path, "utf8")));
}

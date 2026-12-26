// Candidate identity and idle/recovery baseline schemas for ADR-0093 / SIGO-1140.
import { z } from "zod";

import { quietMetadataSchema, verdictSchema } from "./metrics-types.ts";

export const idleScenarioIdSchema = z.enum([
  "foreground-idle-terminal",
  "menu-only-desktop",
  "disconnected-idle-host-daemon",
  "desktop-closed-mobile-connected",
  "hidden-restored-pane",
  "cold-web-open",
  "sleep-wake",
  "host-daemon-restart",
  "core-restart",
  "active-multipane",
]);
export type IdleScenarioId = z.infer<typeof idleScenarioIdSchema>;

const SHA256_PATTERN = /^[0-9a-f]{64}$/;
const COMMIT_PATTERN = /^[0-9a-f]{40}$/;

export const signedPackageIdentitySchema = z.strictObject({
  verified: z.literal(true),
  manifestCommit: z.string().regex(COMMIT_PATTERN),
  manifestVersion: z.string().min(1),
  manifestTag: z.string().min(1),
  archiveName: z.string().min(1),
  archiveSha256: z.string().regex(SHA256_PATTERN),
  appBundleDigestSha256: z.string().regex(SHA256_PATTERN),
  appExecutableDigestSha256: z.string().regex(SHA256_PATTERN),
  daemonExecutableDigestSha256: z.string().regex(SHA256_PATTERN),
  measuredDaemonExecutableDigestSha256: z.string().regex(SHA256_PATTERN),
});
export type SignedPackageIdentity = z.infer<typeof signedPackageIdentitySchema>;

export const candidateIdentitySchema = z.object({
  repoHead: z.string().regex(/^[0-9a-f]{40}$/),
  candidateCommit: z.string().regex(/^[0-9a-f]{40}$/),
  commitMatchesRepo: z.boolean(),
  commitExplicit: z.boolean(),
  gitDirty: z.boolean(),
  packageVersion: z.string().min(1),
  packageBuild: z.string().optional(),
  packageVersionSource: z.enum(["info-plist", "nsh.json", "explicit"]),
  appMode: z.enum(["release", "automation"]),
  appBundle: z.string().min(1),
  appExecutable: z.string().min(1),
  appExecutableDigestSha256: z.string().regex(/^[0-9a-f]{64}$/),
  appBundleDigestSha256: z.string().regex(/^[0-9a-f]{64}$/),
  packageDigestSha256: z.string().regex(/^[0-9a-f]{64}$/),
  packageDigestSource: z.enum(["archive", "provided", "app-bundle"]),
  packageArchivePath: z.string().optional(),
  packageArchiveBytes: z.number().int().nonnegative().optional(),
  packageDigestExplicit: z.boolean(),
  /// Signed release package identity verified alongside the automation-feature measured app.
  signedPackage: signedPackageIdentitySchema.optional(),
  runner: z.object({
    machine: z.string().min(1),
    chip: z.string().min(1),
    os: z.string().min(1),
    hcVersion: z.string().min(1),
    nodeVersion: z.string().min(1),
    arch: z.string().min(1),
  }),
  capturedAt: z.string(),
});
export type CandidateIdentity = z.infer<typeof candidateIdentitySchema>;

export const instrumentationDeltaSchema = z.object({
  trayCommits: z.number().int().nonnegative(),
  trayEquivalentCommits: z.number().int().nonnegative(),
  trayProjectionFetches: z.number().int().nonnegative(),
  periodicSupervisorTicks: z.number().int().nonnegative(),
  projectionRefreshes: z.number().int().nonnegative(),
  trayProjectionSyncs: z.number().int().nonnegative(),
  daemonLivenessPolls: z.number().int().nonnegative(),
  localConnectProbes: z.number().int().nonnegative(),
  connectAttempts: z.number().int().nonnegative(),
  helloCalls: z.number().int().nonnegative(),
  pingCalls: z.number().int().nonnegative(),
  statusCalls: z.number().int().nonnegative(),
  diagnosticsCalls: z.number().int().nonnegative(),
  coreStateCalls: z.number().int().nonnegative(),
  reconnectRequests: z.number().int().nonnegative(),
});
export type InstrumentationDelta = z.infer<typeof instrumentationDeltaSchema>;

export const steadyRoleMetricsSchema = z.object({
  processCount: z.number().int().nonnegative(),
  cpuTimeSec: z.number().nonnegative(),
  cpuPercentMean: z.number().nonnegative(),
  cpuPercentPeak: z.number().nonnegative(),
  wakeups: z.number().int().nonnegative(),
  wakeupsPerMinute: z.number().nonnegative(),
  physicalFootprintMiBMean: z.number().nonnegative(),
  physicalFootprintMiBMax: z.number().nonnegative(),
  physicalFootprintMiBLatest: z.number().nonnegative(),
});
export type SteadyRoleMetrics = z.infer<typeof steadyRoleMetricsSchema>;

export const steadyWindowServerMetricsSchema = z.object({
  cpuTimeSec: z.number().nonnegative(),
  cpuPercentMean: z.number().nonnegative(),
  cpuPercentPeak: z.number().nonnegative(),
  wakeups: z.number().int().nonnegative().nullable(),
  wakeupsPerMinute: z.number().nonnegative().nullable(),
  physicalFootprintMiBMean: z.number().nonnegative().nullable(),
  physicalFootprintMiBMax: z.number().nonnegative().nullable(),
});
export type SteadyWindowServerMetrics = z.infer<typeof steadyWindowServerMetricsSchema>;

export const idleSteadyMeasurementSchema = z.object({
  durationSec: z.number().positive(),
  warmupSec: z.number().nonnegative(),
  sampleCount: z.number().int().positive(),
  roles: z.object({
    desktop: steadyRoleMetricsSchema,
    hostDaemon: steadyRoleMetricsSchema,
    core: steadyRoleMetricsSchema,
    webkitHelpers: steadyRoleMetricsSchema,
    ptyChildren: steadyRoleMetricsSchema,
    windowServer: steadyWindowServerMetricsSchema,
  }),
  external: z.object({
    cpuPercentMean: z.number().nonnegative(),
    cpuPercentMax: z.number().nonnegative(),
  }),
  instrumentationDelta: instrumentationDeltaSchema,
  quiet: quietMetadataSchema,
});
export type IdleSteadyMeasurement = z.infer<typeof idleSteadyMeasurementSchema>;

export const mobileConnectedEvidenceSchema = z.object({
  desktopWindowClosed: z.boolean(),
  desktopProcessRunning: z.boolean(),
  relayConnected: z.boolean(),
  clientKind: z.enum(["relay-account-protocol-fixture", "real-mobile"]),
  limitation: z.string().min(1),
});
export type MobileConnectedEvidence = z.infer<typeof mobileConnectedEvidenceSchema>;

export const coldWebOpenEvidenceSchema = z.object({
  firstActionableMs: z.number().nonnegative(),
  openTabAckMs: z.number().nonnegative(),
  terminalStartupMs: z.number().nonnegative(),
  idlePhysicalFootprintMiB: z.number().nonnegative(),
  webkitHelpersBeforeOpen: z.number().int().nonnegative(),
  webkitHelpersAfterOpen: z.number().int().nonnegative(),
  terminalOnlyWebkitUnallocated: z.boolean(),
});
export type ColdWebOpenEvidence = z.infer<typeof coldWebOpenEvidenceSchema>;

export const hiddenRestoreEvidenceSchema = z.object({
  hiddenDurationSec: z.number().positive(),
  hiddenRenderCountDelta: z.number().int().nonnegative(),
  hiddenFrameSubmissions: z.number().int().nonnegative(),
  restoredRenderCountDelta: z.number().int().nonnegative(),
  restoredStateCurrent: z.boolean(),
});
export type HiddenRestoreEvidence = z.infer<typeof hiddenRestoreEvidenceSchema>;

export const recoveryEvidenceSchema = z.object({
  kind: z.enum(["sleep-wake", "host-daemon-restart", "core-restart"]),
  elapsedMs: z.number().nonnegative(),
  recovered: z.boolean(),
  panesRestored: z.number().int().nonnegative(),
  inputRestored: z.boolean(),
  stateCurrent: z.boolean(),
});
export type RecoveryEvidence = z.infer<typeof recoveryEvidenceSchema>;

export const activeMultipaneEvidenceSchema = z.object({
  panes: z.number().int().positive(),
  outputBytes: z.number().nonnegative(),
  renderCountDelta: z.number().int().positive(),
  presentP50Ms: z.number().nonnegative(),
  presentP95Ms: z.number().nonnegative(),
  keyToEchoP50Ms: z.number().nonnegative(),
  keyToEchoP95Ms: z.number().nonnegative(),
});
export type ActiveMultipaneEvidence = z.infer<typeof activeMultipaneEvidenceSchema>;

export const idleScenarioResultSchema = z.object({
  scenario: idleScenarioIdSchema,
  verdict: verdictSchema,
  reasons: z.array(z.string()),
  measurement: idleSteadyMeasurementSchema,
  coldWebOpen: coldWebOpenEvidenceSchema.optional(),
  mobileConnected: mobileConnectedEvidenceSchema.optional(),
  hiddenRestore: hiddenRestoreEvidenceSchema.optional(),
  recovery: recoveryEvidenceSchema.optional(),
  activeMultipane: activeMultipaneEvidenceSchema.optional(),
});
export type IdleScenarioResult = z.infer<typeof idleScenarioResultSchema>;

export const gate10ResultSchema = z.object({
  gate: z.literal("gate10-idle-recovery"),
  verdict: verdictSchema,
  reasons: z.array(z.string()),
  candidate: candidateIdentitySchema,
  steadyDurationSec: z.number().positive(),
  recoveryDurationSec: z.number().positive(),
  warmupSec: z.number().nonnegative(),
  requestedScenarios: z.array(idleScenarioIdSchema),
  scenarios: z.array(idleScenarioResultSchema),
  quiet: quietMetadataSchema,
});
export type Gate10Result = z.infer<typeof gate10ResultSchema>;

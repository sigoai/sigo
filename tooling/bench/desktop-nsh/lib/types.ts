// Shared Zod schemas and result contracts for the Sigo NSH Desktop performance gate suite (ADR-0087, SIGO-1058).
import { z } from "zod";

import { candidateIdentitySchema, gate10ResultSchema } from "./idle-types.ts";
import {
  cpuBreakdownSchema,
  quietMetadataSchema,
  quietRuleModeSchema,
  verdictSchema,
  type CpuBreakdown,
  type QuietMetadata,
  type QuietRuleMode,
  type Verdict,
} from "./metrics-types.ts";
export { candidateIdentitySchema, gate10ResultSchema } from "./idle-types.ts";
export { cpuBreakdownSchema, quietMetadataSchema, quietRuleModeSchema, verdictSchema };
export type { CpuBreakdown, QuietMetadata, QuietRuleMode, Verdict };

export const gateIdSchema = z.enum([
  "gate1",
  "gate2-startup",
  "gate2-throughput",
  "gate5",
  "gate7",
  "gate8",
  "gate9",
  "gate10-idle-recovery",
]);
export type GateId = z.infer<typeof gateIdSchema>;

export const latencyStatsSchema = z.object({
  n: z.number().int().nonnegative(),
  misses: z.number().int().nonnegative(),
  unstable: z.number().int().nonnegative(),
  minMs: z.number(),
  meanMs: z.number(),
  p50Ms: z.number(),
  p95Ms: z.number(),
  p99Ms: z.number(),
  maxMs: z.number(),
});
export type LatencyStats = z.infer<typeof latencyStatsSchema>;

export const gate1TargetRunSchema = z.object({
  target: z.enum(["nsh-immediate", "nsh-fifo", "ghostty"]),
  refreshHz: z.number().int().positive(),
  samplesRequested: z.number().int().positive(),
  dp088Mode: z.boolean(),
  latency: latencyStatsSchema,
  quiet: quietMetadataSchema,
  rawFile: z.string(),
});
export type Gate1TargetRun = z.infer<typeof gate1TargetRunSchema>;

export const gate1ResultSchema = z.object({
  gate: z.literal("gate1"),
  verdict: verdictSchema,
  reasons: z.array(z.string()),
  runs: z.array(gate1TargetRunSchema),
  quiet: quietMetadataSchema,
});
export type Gate1Result = z.infer<typeof gate1ResultSchema>;

export const startupTrialSchema = z.object({
  kind: z.enum(["cold", "warm"]),
  trialIndex: z.number().int().nonnegative(),
  processSpawnToHealthMs: z.number(),
  processSpawnToConnectedMs: z.number(),
  processSpawnToFirstRenderMs: z.number(),
  /** Prompt text reached the in-memory VT grid; the window may not exist yet. */
  processSpawnToPromptTextMs: z.number(),
  /** Prompt is composited on a display and the pane holds terminal control. */
  processSpawnToPromptMs: z.number(),
});
export type StartupTrial = z.infer<typeof startupTrialSchema>;

export const gate2StartupResultSchema = z.object({
  gate: z.literal("gate2-startup"),
  verdict: verdictSchema,
  reasons: z.array(z.string()),
  coldMedianPromptMs: z.number(),
  warmMedianPromptMs: z.number(),
  warmP95PromptMs: z.number(),
  trials: z.array(startupTrialSchema),
  quiet: quietMetadataSchema,
});
export type Gate2StartupResult = z.infer<typeof gate2StartupResultSchema>;

export const throughputScenarioResultSchema = z.object({
  scenario: z.string(),
  panes: z.number().int().positive(),
  workload: z.enum(["cjk", "seq", "htop", "mixed"]),
  durationMs: z.number().positive(),
  frameP50Ms: z.number(),
  frameP95Ms: z.number(),
  frameMaxMs: z.number(),
  mainThreadCpuMeanPct: z.number(),
  mainThreadCpuMaxPct: z.number(),
  idleFpsAfterStop: z.number(),
  totalOutputBytes: z.number().nonnegative(),
  totalFramesRendered: z.number().int().nonnegative(),
  quiet: quietMetadataSchema,
});
export type ThroughputScenarioResult = z.infer<typeof throughputScenarioResultSchema>;

export const gate2ThroughputResultSchema = z.object({
  gate: z.literal("gate2-throughput"),
  verdict: verdictSchema,
  reasons: z.array(z.string()),
  scenarios: z.array(throughputScenarioResultSchema),
  quiet: quietMetadataSchema,
});
export type Gate2ThroughputResult = z.infer<typeof gate2ThroughputResultSchema>;

export const memoryProcessEntrySchema = z.object({
  pid: z.number().int().positive(),
  name: z.string(),
  role: z.enum(["app", "webkit-helper", "electron", "daemon", "core", "other"]),
  footprintMiB: z.number(),
  peakFootprintMiB: z.number(),
  rssMiB: z.number(),
});
export type MemoryProcessEntry = z.infer<typeof memoryProcessEntrySchema>;

export const memorySceneSampleSchema = z.object({
  scene: z.enum(["idle12", "active12", "idle12-web"]),
  medianFootprintMiB: z.number(),
  medianRssMiB: z.number(),
  footprintSamplesMiB: z.array(z.number()),
  rssSamplesMiB: z.array(z.number()),
  webkitHelperFootprintMiB: z.number(),
  daemonFootprintMiB: z.number(),
  coreFootprintMiB: z.number(),
  vmmapSummaryFile: z.string().optional(),
  processes: z.array(memoryProcessEntrySchema),
  quiet: quietMetadataSchema,
});
export type MemorySceneSample = z.infer<typeof memorySceneSampleSchema>;

export const gate5ResultSchema = z.object({
  gate: z.literal("gate5"),
  verdict: verdictSchema,
  reasons: z.array(z.string()),
  nsh: z.array(memorySceneSampleSchema),
  electronBaseline: z.array(memorySceneSampleSchema).optional(),
  webSurfaceIncluded: z.boolean(),
  quiet: quietMetadataSchema,
});
export type Gate5Result = z.infer<typeof gate5ResultSchema>;

export const gate7ScenarioResultSchema = z.object({
  workload: z.enum(["htop", "mixed"]),
  floodPanes: z.number().int().positive(),
  latency: latencyStatsSchema,
  clientKeyToPresentP50Ms: z.number().optional(),
  clientRenderP95Ms: z.number(),
  floodOutputBytes: z.number().nonnegative(),
  floodPaneFpsMean: z.number(),
  backendCpuIsolated: z.boolean(),
  ghosttyControlP50Ms: z.number().optional(),
  quiet: quietMetadataSchema,
  rawFile: z.string(),
});
export type Gate7ScenarioResult = z.infer<typeof gate7ScenarioResultSchema>;

export const gate7ResultSchema = z.object({
  gate: z.literal("gate7"),
  verdict: verdictSchema,
  reasons: z.array(z.string()),
  ghosttyIdleP50Ms: z.number().optional(),
  scenarios: z.array(gate7ScenarioResultSchema),
  quiet: quietMetadataSchema,
});
export type Gate7Result = z.infer<typeof gate7ResultSchema>;

export const resizeAuditSchema = z.object({
  framesTotal: z.number().int().nonnegative(),
  sizeChanges: z.number().int().nonnegative(),
  dividerFramesDetected: z.number().int().nonnegative(),
  dividerSpanPx: z.number().nonnegative(),
  blankFrames: z.number().int().nonnegative(),
  staleFrames: z.number().int().nonnegative(),
  presentP50Ms: z.number(),
  presentP95Ms: z.number(),
  liveResizePresentCount: z.number().int().nonnegative(),
  pass: z.boolean(),
  quiet: quietMetadataSchema,
});
export type ResizeAudit = z.infer<typeof resizeAuditSchema>;

export const tearAuditSchema = z.object({
  label: z.string(),
  presentMode: z.enum(["immediate", "fifo"]),
  fullscreen: z.boolean(),
  framesTotal: z.number().int().nonnegative(),
  validBarFrames: z.number().int().nonnegative(),
  tornFrames: z.number().int().nonnegative(),
  pass: z.boolean(),
  quiet: quietMetadataSchema,
});
export type TearAudit = z.infer<typeof tearAuditSchema>;

export const scrollAuditSchema = z.object({
  framesRendered: z.number().int().nonnegative(),
  presentP50Ms: z.number(),
  presentP95Ms: z.number(),
  idleFpsAfterSettle: z.number(),
  pass: z.boolean(),
  quiet: quietMetadataSchema,
});
export type ScrollAudit = z.infer<typeof scrollAuditSchema>;

export const gate8ResultSchema = z.object({
  gate: z.literal("gate8"),
  verdict: verdictSchema,
  reasons: z.array(z.string()),
  windowResize: resizeAuditSchema.optional(),
  dividerDrag: resizeAuditSchema.optional(),
  tearing: z.array(tearAuditSchema),
  inertialScroll: scrollAuditSchema.optional(),
  quiet: quietMetadataSchema,
});
export type Gate8Result = z.infer<typeof gate8ResultSchema>;

export const steadyCpuMeasurementSchema = z.object({
  runtime: z.enum(["nsh", "electron"]),
  durationSec: z.number().positive(),
  appCpuTimeDeltaSec: z.number().nonnegative(),
  appCpuPercentMean: z.number().nonnegative(),
  appCpuPercentPeak: z.number().nonnegative(),
  daemonCpuTimeDeltaSec: z.number().nonnegative(),
  coreCpuTimeDeltaSec: z.number().nonnegative(),
  processCount: z.number().int().nonnegative(),
  unfocusedFpsCap: z.number().positive().optional(),
  quiet: quietMetadataSchema,
});
export type SteadyCpuMeasurement = z.infer<typeof steadyCpuMeasurementSchema>;

export const shellStallCheckSchema = z.object({
  dividerDragFrameGapP95Ms: z.number(),
  dividerDragFrameGapMaxMs: z.number(),
  stallsOverOneFrame: z.number().int().nonnegative(),
  quiet: quietMetadataSchema,
});
export type ShellStallCheck = z.infer<typeof shellStallCheckSchema>;

export const switchLatencySchema = z.object({
  name: z.enum(["tab", "space", "agent"]),
  clicks: z.number().int().nonnegative(),
  /** Clicks after which the content never changed. */
  missed: z.number().int().nonnegative(),
  /** From the mouse button going down to the content being on screen. */
  p50Ms: z.number(),
  p95Ms: z.number(),
  maxMs: z.number(),
  /** The clicks that opened each of the two places for the first time. */
  firstMs: z.array(z.number()),
});
export type SwitchLatency = z.infer<typeof switchLatencySchema>;

export const switchCheckSchema = z.object({
  switches: z.array(switchLatencySchema).min(1),
  quiet: quietMetadataSchema,
});
export type SwitchCheck = z.infer<typeof switchCheckSchema>;

export const gate9ResultSchema = z.object({
  gate: z.literal("gate9"),
  verdict: verdictSchema,
  reasons: z.array(z.string()),
  shellStall: shellStallCheckSchema.optional(),
  switchCheck: switchCheckSchema.optional(),
  nshSteady: steadyCpuMeasurementSchema.optional(),
  electronSteady: steadyCpuMeasurementSchema.optional(),
  unfocusedCapDiagnostic: steadyCpuMeasurementSchema.optional(),
  quiet: quietMetadataSchema,
});
export type Gate9Result = z.infer<typeof gate9ResultSchema>;

export const anyGateResultSchema = z.discriminatedUnion("gate", [
  gate1ResultSchema,
  gate2StartupResultSchema,
  gate2ThroughputResultSchema,
  gate5ResultSchema,
  gate7ResultSchema,
  gate8ResultSchema,
  gate9ResultSchema,
  gate10ResultSchema,
]);
export type AnyGateResult = z.infer<typeof anyGateResultSchema>;

export const suiteHostMetadataSchema = z.object({
  machine: z.string(),
  chip: z.string(),
  os: z.string(),
  hcVersion: z.string(),
  sigoCommit: z.string(),
  appBundle: z.string(),
  appMode: z.enum(["release", "automation"]),
  displays: z.array(
    z.object({
      name: z.string(),
      refreshHz: z.number(),
      scaleFactor: z.number(),
      width: z.number(),
      height: z.number(),
    }),
  ),
  candidate: candidateIdentitySchema.optional(),
  startedAt: z.string(),
  finishedAt: z.string(),
});
export type SuiteHostMetadata = z.infer<typeof suiteHostMetadataSchema>;

export const suiteReportSchema = z.object({
  schemaVersion: z.literal(1),
  host: suiteHostMetadataSchema,
  overallVerdict: verdictSchema,
  gates: z.array(anyGateResultSchema),
});
export type SuiteReport = z.infer<typeof suiteReportSchema>;

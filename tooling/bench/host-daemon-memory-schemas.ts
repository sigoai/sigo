// Benchmark report schemas, distributions, and observed-run records for Host daemon memory measurements.
import { z } from "zod";

export interface PsProcessEntry {
  readonly pid: number;
  readonly ppid: number;
  readonly rssKiB: number;
  readonly command?: string;
}

export interface VmmapSummary {
  readonly physicalBytes: number;
  readonly peakPhysicalBytes?: number;
}

export interface SmapsRollupSummary {
  readonly pssBytes: number;
  readonly rssBytes?: number;
}

export interface ProcessMemorySample {
  readonly pid: number;
  readonly rssKiB: number;
  readonly primaryBytes: number | null;
}

export const primaryMemoryMetricSchema = z.enum(["macos_physical_footprint", "linux_pss"]);
export type PrimaryMemoryMetric = z.infer<typeof primaryMemoryMetricSchema>;

export const buildLabelSchema = z.enum(["baseline", "candidate"]);
export type BuildLabel = z.infer<typeof buildLabelSchema>;

export const memorySampleSchema = z.object({
  processes: z.number().int().nonnegative(),
  sampledProcesses: z.number().int().nonnegative(),
  skippedProcesses: z.number().int().nonnegative(),
  primaryMetric: primaryMemoryMetricSchema,
  primaryMiB: z.number().nonnegative(),
  rssMiB: z.number().nonnegative(),
});
export type MemorySample = z.infer<typeof memorySampleSchema>;

export const numericDistributionStatsSchema = z.object({
  count: z.number().int().nonnegative(),
  min: z.number().nonnegative().nullable(),
  p50: z.number().nonnegative().nullable(),
  p95: z.number().nonnegative().nullable(),
  max: z.number().nonnegative().nullable(),
  samples: z.array(z.number().nonnegative()),
});
export type NumericDistributionStats = z.infer<typeof numericDistributionStatsSchema>;

export const latencyStatsSchema = z.object({
  count: z.number().int().nonnegative(),
  minMs: z.number().nonnegative().nullable(),
  p50Ms: z.number().nonnegative().nullable(),
  p95Ms: z.number().nonnegative().nullable(),
  maxMs: z.number().nonnegative().nullable(),
  samplesMs: z.array(z.number().nonnegative()),
});
export type LatencyStats = z.infer<typeof latencyStatsSchema>;

export const realClientRestartOutcomeSchema = z.object({
  recovered: z.boolean(),
  outcome: z.enum(["recovered", "auth_lost", "timeout", "error"]),
  elapsedMs: z.number().nonnegative().nullable(),
  detail: z.string(),
});
export type RealClientRestartOutcome = z.infer<typeof realClientRestartOutcomeSchema>;

export const realClientRestartPathSchema = z.object({
  attempts: z.number().int().nonnegative(),
  recoveredCount: z.number().int().nonnegative(),
  latencyMs: latencyStatsSchema,
  outcomes: z.array(realClientRestartOutcomeSchema),
  probePidPreserved: z.boolean(),
});
export type RealClientRestartPath = z.infer<typeof realClientRestartPathSchema>;

export const hostDaemonBenchmarkRunSchema = z.object({
  iteration: z.number().int().nonnegative(),
  build: buildLabelSchema,
  scenarios: z.object({
    workbenchClosed: z.object({
      idle: memorySampleSchema,
      sampleCount: z.number().int().positive(),
      settleElapsedMs: z.number().nonnegative().optional(),
    }),
    backgroundConfiguredIdle: z.object({
      botsCount: z.number().int().nonnegative(),
      routinesCount: z.number().int().nonnegative(),
      idle: memorySampleSchema,
      sampleCount: z.number().int().positive(),
      settleElapsedMs: z.number().nonnegative().optional(),
    }),
    workspaceOutboxPending: z.object({
      queuedMutations: z.number().int().nonnegative(),
      drainedWithoutWorkbench: z.boolean(),
      drainElapsedMs: z.number().nonnegative().nullable(),
      beforeDrain: memorySampleSchema,
      afterDrain: memorySampleSchema,
      peakPrimaryMiB: z.number().nonnegative().optional(),
      peakRssMiB: z.number().nonnegative(),
    }),
    sustainedOutput: z.object({
      terminalCount: z.number().int().positive(),
      floodTerminalCount: z.number().int().nonnegative(),
      floodRateBytesPerSec: z.number().int().nonnegative(),
      idleBeforeLoad: memorySampleSchema,
      loaded: memorySampleSchema,
      peakMemory: z.object({
        primaryMetric: primaryMemoryMetricSchema,
        primaryMiB: z.number().nonnegative(),
        rssMiB: z.number().nonnegative(),
        sampleCount: z.number().int().positive(),
      }),
      inputReceiptMs: z.object({
        local: latencyStatsSchema,
        relay: latencyStatsSchema,
      }),
    }),
    ordinaryRestart: z.object({
      scriptExplicitReattach: z.object({
        local: latencyStatsSchema,
        relay: latencyStatsSchema,
        combined: latencyStatsSchema,
        probePidPreserved: z.boolean(),
      }),
      realClientAutoReconnect: z.object({
        local: realClientRestartPathSchema,
        relay: realClientRestartPathSchema,
      }),
    }),
  }),
});
export type HostDaemonBenchmarkRun = z.infer<typeof hostDaemonBenchmarkRunSchema>;

const buildSummarySchema = z.object({
  runCount: z.number().int().positive(),
  workbenchClosed: z.object({
    processes: numericDistributionStatsSchema,
    primaryMiB: numericDistributionStatsSchema,
    rssMiB: numericDistributionStatsSchema,
  }),
  backgroundConfiguredIdle: z.object({
    processes: numericDistributionStatsSchema,
    primaryMiB: numericDistributionStatsSchema,
    rssMiB: numericDistributionStatsSchema,
  }),
  workspaceOutboxPending: z.object({
    beforeDrainPrimaryMiB: numericDistributionStatsSchema,
    afterDrainPrimaryMiB: numericDistributionStatsSchema,
    peakPrimaryMiB: numericDistributionStatsSchema,
    peakRssMiB: numericDistributionStatsSchema,
    drainElapsedMs: latencyStatsSchema,
    allDrainedWithoutWorkbench: z.boolean(),
  }),
  sustainedOutput: z.object({
    loadedPrimaryMiB: numericDistributionStatsSchema,
    peakPrimaryMiB: numericDistributionStatsSchema,
    peakRssMiB: numericDistributionStatsSchema,
    localInputReceiptMs: latencyStatsSchema,
    relayInputReceiptMs: latencyStatsSchema,
  }),
  scriptExplicitReattach: z.object({
    localMs: latencyStatsSchema,
    relayMs: latencyStatsSchema,
    combinedMs: latencyStatsSchema,
    allProbePidsPreserved: z.boolean(),
  }),
  realClientAutoReconnect: z.object({
    local: z.object({
      attempts: z.number().int().nonnegative(),
      recoveredCount: z.number().int().nonnegative(),
      latencyMs: latencyStatsSchema,
      outcomes: z.array(realClientRestartOutcomeSchema),
      allProbePidsPreserved: z.boolean(),
    }),
    relay: z.object({
      attempts: z.number().int().nonnegative(),
      recoveredCount: z.number().int().nonnegative(),
      latencyMs: latencyStatsSchema,
      outcomes: z.array(realClientRestartOutcomeSchema),
      allProbePidsPreserved: z.boolean(),
    }),
  }),
});
export type BuildBenchmarkSummary = z.infer<typeof buildSummarySchema>;

const restartDefinitionSchema = z.object({
  startPoint: z.string().min(1),
  endPoint: z.string().min(1),
  targetP95Ms: z.number().positive().nullable(),
  enforcement: z.enum(["record_only", "enforced"]),
});

export const buildMetadataSchema = z.object({
  label: buildLabelSchema,
  binaryPath: z.string().min(1),
  executableBytes: z.number().int().positive(),
  appVersion: z.string().min(1).nullable(),
  bunVersion: z.string().min(1).nullable(),
  versionOutput: z.string().min(1).nullable(),
});
export type BuildMetadata = z.infer<typeof buildMetadataSchema>;

const idleSettleConfigSchema = z.object({
  runtimeIdleMs: z.number().int().positive(),
  replicaIdleMs: z.number().int().positive(),
  stableWindowMs: z.number().int().positive(),
  maxWaitMs: z.number().int().positive(),
});

export const hostDaemonBenchmarkReportSchema = z.object({
  schemaVersion: z.literal(1),
  generatedAt: z.string().min(1),
  mode: z.enum(["single_build", "ab_alternating"]),
  environment: z.object({
    commitSha: z.string().min(1),
    appVersion: z.string().min(1),
    platform: z.enum(["darwin", "linux"]),
    osRelease: z.string().min(1),
    arch: z.string().min(1),
    cpuModel: z.string().min(1),
    memoryGiB: z.number().positive(),
    nodeVersion: z.string().min(1),
    bunVersion: z.string().nullable(),
    hcVersion: z.string().min(1),
  }),
  methodology: z.object({
    memoryMetric: primaryMemoryMetricSchema,
    memoryDefinition: z.string().min(1),
    percentileMethod: z.literal("nearest_rank"),
    idleSettle: idleSettleConfigSchema.optional(),
    inputReceiptDefinition: z.object({
      startPoint: z.string().min(1),
      endPoint: z.string().min(1),
      transportPhases: z.array(z.string().min(1)).min(1),
    }),
    restartRecoveryDefinitions: z.object({
      real_client_auto_reconnect: restartDefinitionSchema,
      script_explicit_reattach: restartDefinitionSchema,
    }),
  }),
  builds: z.object({
    baseline: buildMetadataSchema,
    candidate: buildMetadataSchema.optional(),
  }),
  runs: z.array(hostDaemonBenchmarkRunSchema).min(1),
  summary: z.object({
    baseline: buildSummarySchema.optional(),
    candidate: buildSummarySchema.optional(),
  }),
});
export type HostDaemonBenchmarkReport = z.infer<typeof hostDaemonBenchmarkReportSchema>;

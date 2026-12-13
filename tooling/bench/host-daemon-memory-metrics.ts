import { z } from "zod";

const KIB = 1024;
const MIB = 1024 * 1024;

const VMMAP_UNITS: Readonly<Record<string, number>> = {
  B: 1,
  K: KIB,
  M: MIB,
  G: 1024 * MIB,
  T: 1024 * 1024 * MIB,
};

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

function roundTwo(value: number): number {
  return Math.round(value * 100) / 100;
}

/** Parse `ps -Ao pid=,ppid=,rss=,comm=` (or `pid=,ppid=,rss=`) lines into process records. */
export function parsePsSnapshot(output: string): PsProcessEntry[] {
  const entries: PsProcessEntry[] = [];
  for (const rawLine of output.split(/\r?\n/)) {
    const line = rawLine.trim();
    if (!line) continue;
    const match = /^(\d+)\s+(\d+)\s+(\d+)(?:\s+(.+))?$/.exec(line);
    if (!match) continue;
    const pid = Number(match[1]);
    const ppid = Number(match[2]);
    const rssKiB = Number(match[3]);
    const command = match[4]?.trim();
    if (!Number.isSafeInteger(pid) || !Number.isSafeInteger(ppid) || !Number.isFinite(rssKiB)) {
      continue;
    }
    entries.push({ pid, ppid, rssKiB, ...(command ? { command } : {}) });
  }
  return entries;
}

/** Collect `rootPid` and all transitive descendants from a `ps` snapshot (cycle-safe). */
export function collectProcessTree(
  snapshot: readonly PsProcessEntry[],
  rootPid: number,
): PsProcessEntry[] {
  const root = snapshot.find((entry) => entry.pid === rootPid);
  if (!root) return [];
  const tree: PsProcessEntry[] = [root];
  const seen = new Set<number>([root.pid]);
  for (const current of tree) {
    for (const candidate of snapshot) {
      if (candidate.ppid === current.pid && !seen.has(candidate.pid)) {
        seen.add(candidate.pid);
        tree.push(candidate);
      }
    }
  }
  return tree;
}

function parseVmmapSizeBytes(rawValue: string, unit: string): number | null {
  const numeric = Number(rawValue);
  const multiplier = VMMAP_UNITS[unit];
  if (!Number.isFinite(numeric) || numeric < 0 || multiplier === undefined) return null;
  return Math.round(numeric * multiplier);
}

/** Parse macOS `vmmap -summary <pid>` output for physical footprint (and peak if present). */
export function parseVmmapSummary(output: string): VmmapSummary | null {
  const physicalMatch = /^Physical footprint:\s+([\d.]+)([BKMGT])$/m.exec(output);
  if (!physicalMatch?.[1] || !physicalMatch[2]) return null;
  const physicalBytes = parseVmmapSizeBytes(physicalMatch[1], physicalMatch[2]);
  if (physicalBytes === null) return null;
  const peakMatch = /^Physical footprint \(peak\):\s+([\d.]+)([BKMGT])$/m.exec(output);
  const peakPhysicalBytes =
    peakMatch?.[1] && peakMatch[2] ? parseVmmapSizeBytes(peakMatch[1], peakMatch[2]) : null;
  return {
    physicalBytes,
    ...(peakPhysicalBytes !== null && { peakPhysicalBytes }),
  };
}

/** Parse Linux `/proc/<pid>/smaps_rollup` output for proportional set size (PSS) and RSS. */
export function parseSmapsRollup(output: string): SmapsRollupSummary | null {
  const pssMatch = /^Pss:\s+(\d+)\s+kB$/m.exec(output);
  if (!pssMatch?.[1]) return null;
  const pssKiB = Number(pssMatch[1]);
  if (!Number.isFinite(pssKiB) || pssKiB < 0) return null;
  const rssMatch = /^Rss:\s+(\d+)\s+kB$/m.exec(output);
  const rssKiB = rssMatch?.[1] ? Number(rssMatch[1]) : Number.NaN;
  return {
    pssBytes: pssKiB * KIB,
    ...(Number.isFinite(rssKiB) && rssKiB >= 0 && { rssBytes: rssKiB * KIB }),
  };
}

/** Compute nearest-rank p50, p95, min, and max for unitless/MiB/count distributions. */
export function computeNumericStats(samples: readonly number[]): NumericDistributionStats {
  if (samples.length === 0) {
    return {
      count: 0,
      min: null,
      p50: null,
      p95: null,
      max: null,
      samples: [],
    };
  }
  const sorted = samples.toSorted((a, b) => a - b);
  const rank = (percentile: number): number => {
    const index = Math.max(
      0,
      Math.min(sorted.length - 1, Math.ceil(percentile * sorted.length) - 1),
    );
    return sorted[index] ?? 0;
  };
  return {
    count: sorted.length,
    min: roundTwo(sorted[0] ?? 0),
    p50: roundTwo(rank(0.5)),
    p95: roundTwo(rank(0.95)),
    max: roundTwo(sorted[sorted.length - 1] ?? 0),
    samples: samples.map(roundTwo),
  };
}

/** Compute nearest-rank p50, p95, min, and max in milliseconds matching `tooling/bench/relay-measure.ts`. */
export function computeLatencyStats(samples: readonly number[]): LatencyStats {
  const stats = computeNumericStats(samples);
  return {
    count: stats.count,
    minMs: stats.min,
    p50Ms: stats.p50,
    p95Ms: stats.p95,
    maxMs: stats.max,
    samplesMs: stats.samples,
  };
}

export function primaryMetricForPlatform(platform: "darwin" | "linux"): PrimaryMemoryMetric {
  return platform === "darwin" ? "macos_physical_footprint" : "linux_pss";
}

/** Aggregate whole-process-tree memory from per-process RSS and platform footprint samples. */
export function aggregateTreeMemory(
  platform: "darwin" | "linux",
  samples: readonly ProcessMemorySample[],
): MemorySample {
  let primaryBytes = 0;
  let rssKiB = 0;
  let sampledProcesses = 0;
  let skippedProcesses = 0;
  for (const sample of samples) {
    rssKiB += sample.rssKiB;
    if (sample.primaryBytes === null) {
      skippedProcesses += 1;
    } else {
      primaryBytes += sample.primaryBytes;
      sampledProcesses += 1;
    }
  }
  return {
    processes: samples.length,
    sampledProcesses,
    skippedProcesses,
    primaryMetric: primaryMetricForPlatform(platform),
    primaryMiB: roundTwo(primaryBytes / MIB),
    rssMiB: roundTwo(rssKiB / KIB),
  };
}

function summarizeBuildRuns(runs: readonly HostDaemonBenchmarkRun[]): BuildBenchmarkSummary {
  const localAutoOutcomes = runs.flatMap(
    (run) => run.scenarios.ordinaryRestart.realClientAutoReconnect.local.outcomes,
  );
  const relayAutoOutcomes = runs.flatMap(
    (run) => run.scenarios.ordinaryRestart.realClientAutoReconnect.relay.outcomes,
  );
  return {
    runCount: runs.length,
    workbenchClosed: {
      processes: computeNumericStats(
        runs.map((run) => run.scenarios.workbenchClosed.idle.processes),
      ),
      primaryMiB: computeNumericStats(
        runs.map((run) => run.scenarios.workbenchClosed.idle.primaryMiB),
      ),
      rssMiB: computeNumericStats(runs.map((run) => run.scenarios.workbenchClosed.idle.rssMiB)),
    },
    backgroundConfiguredIdle: {
      processes: computeNumericStats(
        runs.map((run) => run.scenarios.backgroundConfiguredIdle.idle.processes),
      ),
      primaryMiB: computeNumericStats(
        runs.map((run) => run.scenarios.backgroundConfiguredIdle.idle.primaryMiB),
      ),
      rssMiB: computeNumericStats(
        runs.map((run) => run.scenarios.backgroundConfiguredIdle.idle.rssMiB),
      ),
    },
    workspaceOutboxPending: {
      beforeDrainPrimaryMiB: computeNumericStats(
        runs.map((run) => run.scenarios.workspaceOutboxPending.beforeDrain.primaryMiB),
      ),
      afterDrainPrimaryMiB: computeNumericStats(
        runs.map((run) => run.scenarios.workspaceOutboxPending.afterDrain.primaryMiB),
      ),
      peakPrimaryMiB: computeNumericStats(
        runs.flatMap((run) =>
          run.scenarios.workspaceOutboxPending.peakPrimaryMiB === undefined
            ? []
            : [run.scenarios.workspaceOutboxPending.peakPrimaryMiB],
        ),
      ),
      peakRssMiB: computeNumericStats(
        runs.map((run) => run.scenarios.workspaceOutboxPending.peakRssMiB),
      ),
      drainElapsedMs: computeLatencyStats(
        runs.flatMap((run) =>
          run.scenarios.workspaceOutboxPending.drainElapsedMs === null
            ? []
            : [run.scenarios.workspaceOutboxPending.drainElapsedMs],
        ),
      ),
      allDrainedWithoutWorkbench: runs.every(
        (run) => run.scenarios.workspaceOutboxPending.drainedWithoutWorkbench,
      ),
    },
    sustainedOutput: {
      loadedPrimaryMiB: computeNumericStats(
        runs.map((run) => run.scenarios.sustainedOutput.loaded.primaryMiB),
      ),
      peakPrimaryMiB: computeNumericStats(
        runs.map((run) => run.scenarios.sustainedOutput.peakMemory.primaryMiB),
      ),
      peakRssMiB: computeNumericStats(
        runs.map((run) => run.scenarios.sustainedOutput.peakMemory.rssMiB),
      ),
      localInputReceiptMs: computeLatencyStats(
        runs.flatMap((run) => run.scenarios.sustainedOutput.inputReceiptMs.local.samplesMs),
      ),
      relayInputReceiptMs: computeLatencyStats(
        runs.flatMap((run) => run.scenarios.sustainedOutput.inputReceiptMs.relay.samplesMs),
      ),
    },
    scriptExplicitReattach: {
      localMs: computeLatencyStats(
        runs.flatMap((run) => run.scenarios.ordinaryRestart.scriptExplicitReattach.local.samplesMs),
      ),
      relayMs: computeLatencyStats(
        runs.flatMap((run) => run.scenarios.ordinaryRestart.scriptExplicitReattach.relay.samplesMs),
      ),
      combinedMs: computeLatencyStats(
        runs.flatMap(
          (run) => run.scenarios.ordinaryRestart.scriptExplicitReattach.combined.samplesMs,
        ),
      ),
      allProbePidsPreserved: runs.every(
        (run) => run.scenarios.ordinaryRestart.scriptExplicitReattach.probePidPreserved,
      ),
    },
    realClientAutoReconnect: {
      local: {
        attempts: runs.reduce(
          (sum, run) => sum + run.scenarios.ordinaryRestart.realClientAutoReconnect.local.attempts,
          0,
        ),
        recoveredCount: runs.reduce(
          (sum, run) =>
            sum + run.scenarios.ordinaryRestart.realClientAutoReconnect.local.recoveredCount,
          0,
        ),
        latencyMs: computeLatencyStats(
          runs.flatMap(
            (run) =>
              run.scenarios.ordinaryRestart.realClientAutoReconnect.local.latencyMs.samplesMs,
          ),
        ),
        outcomes: localAutoOutcomes,
        allProbePidsPreserved: runs.every(
          (run) => run.scenarios.ordinaryRestart.realClientAutoReconnect.local.probePidPreserved,
        ),
      },
      relay: {
        attempts: runs.reduce(
          (sum, run) => sum + run.scenarios.ordinaryRestart.realClientAutoReconnect.relay.attempts,
          0,
        ),
        recoveredCount: runs.reduce(
          (sum, run) =>
            sum + run.scenarios.ordinaryRestart.realClientAutoReconnect.relay.recoveredCount,
          0,
        ),
        latencyMs: computeLatencyStats(
          runs.flatMap(
            (run) =>
              run.scenarios.ordinaryRestart.realClientAutoReconnect.relay.latencyMs.samplesMs,
          ),
        ),
        outcomes: relayAutoOutcomes,
        allProbePidsPreserved: runs.every(
          (run) => run.scenarios.ordinaryRestart.realClientAutoReconnect.relay.probePidPreserved,
        ),
      },
    },
  };
}

/** Aggregate per-run benchmark measurements into baseline/candidate build summaries. */
export function summarizeBenchmarkRuns(runs: readonly HostDaemonBenchmarkRun[]): {
  baseline?: BuildBenchmarkSummary;
  candidate?: BuildBenchmarkSummary;
} {
  const baselineRuns = runs.filter((run) => run.build === "baseline");
  const candidateRuns = runs.filter((run) => run.build === "candidate");
  return {
    ...(baselineRuns.length > 0 && { baseline: summarizeBuildRuns(baselineRuns) }),
    ...(candidateRuns.length > 0 && { candidate: summarizeBuildRuns(candidateRuns) }),
  };
}

export {
  buildRunSchedule,
  formatBenchmarkReportMarkdown,
  parseBenchmarkConfig,
  type HostDaemonBenchmarkConfig,
} from "./host-daemon-memory-report.ts";

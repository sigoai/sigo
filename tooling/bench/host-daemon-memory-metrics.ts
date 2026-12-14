const KIB = 1024;
const MIB = 1024 * 1024;

const VMMAP_UNITS: Readonly<Record<string, number>> = {
  B: 1,
  K: KIB,
  M: MIB,
  G: 1024 * MIB,
  T: 1024 * 1024 * MIB,
};

import type {
  BuildBenchmarkSummary,
  HostDaemonBenchmarkRun,
  LatencyStats,
  MemorySample,
  NumericDistributionStats,
  PrimaryMemoryMetric,
  ProcessMemorySample,
  PsProcessEntry,
  SmapsRollupSummary,
  VmmapSummary,
} from "./host-daemon-memory-schemas.ts";

export type {
  BuildBenchmarkSummary,
  BuildLabel,
  BuildMetadata,
  HostDaemonBenchmarkReport,
  HostDaemonBenchmarkRun,
  LatencyStats,
  MemorySample,
  NumericDistributionStats,
  PrimaryMemoryMetric,
  ProcessMemorySample,
  PsProcessEntry,
  RealClientRestartOutcome,
  RealClientRestartPath,
  SmapsRollupSummary,
  VmmapSummary,
} from "./host-daemon-memory-schemas.ts";
export {
  buildLabelSchema,
  buildMetadataSchema,
  hostDaemonBenchmarkReportSchema,
  hostDaemonBenchmarkRunSchema,
  latencyStatsSchema,
  memorySampleSchema,
  numericDistributionStatsSchema,
  primaryMemoryMetricSchema,
  realClientRestartOutcomeSchema,
  realClientRestartPathSchema,
} from "./host-daemon-memory-schemas.ts";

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

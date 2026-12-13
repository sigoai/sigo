// Pure process, memory, Unix socket, React panel commit, and WebGPU stage metric parsers/aggregators (SIGO-458).
import { summarizeLatencies, type LatencySummary } from "../key-to-pixel/stats.ts";
import { summarizeCpuSamples, type CpuSummary } from "../terminal-compare/cpu-stats.ts";

const BYTES_PER_MIB = 1024 * 1024;

export interface ElectronProcessMetricEntry {
  readonly pid: number;
  readonly type: string;
  readonly serviceName?: string;
  readonly name?: string;
}

export interface DesktopProcessMap {
  readonly mainPid: number;
  readonly rendererPid: number;
  readonly gpuPid: number;
  readonly hostDaemonPid: number;
  readonly allClientPids: readonly number[];
}

export interface PsPidMetric {
  readonly cpuPercent: number;
  readonly rssBytes: number;
}

export interface FootprintPidMetric {
  readonly footprintBytes: number;
  readonly peakFootprintBytes: number;
}

export interface ProcessResourceTick {
  readonly atMs: number;
  readonly main: PsPidMetric;
  readonly renderer: PsPidMetric;
  readonly gpu: PsPidMetric;
  readonly companion: PsPidMetric;
}

export interface SingleProcessResourceSummary {
  readonly pid: number;
  readonly cpu: CpuSummary;
  readonly rssMeanMiB: number;
  readonly rssPeakMiB: number;
  readonly physicalFootprintBytes: number;
  readonly physicalFootprintPeakBytes: number;
  readonly physicalFootprintMiB: number;
  readonly physicalFootprintPeakMiB: number;
}

export interface DesktopResourceSummary {
  readonly sampleCount: number;
  readonly main: SingleProcessResourceSummary;
  readonly renderer: SingleProcessResourceSummary;
  readonly gpu: SingleProcessResourceSummary;
  readonly companion: SingleProcessResourceSummary;
  readonly totalClient: Omit<SingleProcessResourceSummary, "pid">;
}

export interface UnixSocketCount {
  readonly companionToCoreSockets: number;
  readonly companionTotalUnixSockets: number;
  readonly coreBoundOrAcceptedSockets: number;
}

export interface PanelCommitSummary {
  readonly totalCommitsDelta: number;
  readonly commitsPerSec: number;
  readonly distinctPanelsCommitted: number;
  readonly maxSinglePanelCommitsDelta: number;
}

export interface StageSubmitSample {
  readonly at: number;
  readonly submitCallMs: number;
  readonly gpuMs?: number;
}

export interface LongTaskSample {
  readonly at: number;
  readonly duration: number;
}

export interface StageWindowSummary {
  readonly durationMs: number;
  readonly submitCount: number;
  readonly submitsPerSec: number;
  readonly submitCallCpuMs: LatencySummary | null;
  readonly gpuWorkMs: LatencySummary | null;
  readonly longTasks: {
    readonly count: number;
    readonly over50MsCount: number;
    readonly totalMs: number;
    readonly maxMs: number;
    readonly p95Ms: number;
  };
  readonly raf: {
    readonly summaryMs: LatencySummary | null;
    readonly longFramesOver16: number;
    readonly longFramesOver33: number;
  };
}

/** Map Electron `app.getAppMetrics()` records onto the four Sigo desktop processes. */
export function resolveDesktopProcessMap(
  entries: readonly ElectronProcessMetricEntry[],
): DesktopProcessMap {
  const main = entries.find((e) => e.type === "Browser");
  const renderer = entries.find((e) => e.type === "Tab");
  const gpu = entries.find((e) => e.type === "GPU");
  const hostDaemon = entries.find(
    (e) =>
      e.type === "Utility" &&
      (e.serviceName === "Sigo Host daemon" || e.name === "Sigo Host daemon"),
  );

  if (!main) throw new Error("Electron app.getAppMetrics() is missing Browser (Main) process.");
  if (!renderer) throw new Error("Electron app.getAppMetrics() is missing Tab (Renderer) process.");
  if (!gpu) throw new Error("Electron app.getAppMetrics() is missing GPU process.");
  if (!hostDaemon) {
    throw new Error("Electron app.getAppMetrics() is missing Sigo Host daemon UtilityProcess.");
  }

  return {
    mainPid: main.pid,
    rendererPid: renderer.pid,
    gpuPid: gpu.pid,
    hostDaemonPid: hostDaemon.pid,
    allClientPids: [main.pid, renderer.pid, gpu.pid, hostDaemon.pid],
  };
}

/** Parse `ps -p <pids> -o pid=,pcpu=,rss=` where RSS is reported in KiB. */
export function parsePsPidMetrics(raw: string): Map<number, PsPidMetric> {
  const result = new Map<number, PsPidMetric>();
  for (const line of raw.split("\n")) {
    const trimmed = line.trim();
    if (!trimmed) continue;
    const match = /^(\d+)\s+(\d+(?:\.\d+)?)\s+(\d+)$/.exec(trimmed);
    if (!match) continue;
    const pid = Number(match[1]);
    const cpuPercent = Number(match[2]);
    const rssKiB = Number(match[3]);
    if (!Number.isFinite(pid) || !Number.isFinite(cpuPercent) || !Number.isFinite(rssKiB)) {
      continue;
    }
    result.set(pid, {
      cpuPercent,
      rssBytes: rssKiB * 1024,
    });
  }
  return result;
}

/** Parse `/usr/bin/footprint -f bytes --noCategories -p <pid1> -p <pid2> ...` output on macOS. */
export function parseFootprintBytesOutput(raw: string): Map<number, FootprintPidMetric> {
  const result = new Map<number, FootprintPidMetric>();
  let currentPid: number | undefined;
  for (const line of raw.split("\n")) {
    if (line.includes("Summary Footprint:")) {
      currentPid = undefined;
      continue;
    }
    const header = /\[(\d+)\]:.*Footprint:\s+(\d+)\s+B/.exec(line);
    if (header) {
      const pid = Number(header[1]);
      const bytes = Number(header[2]);
      if (Number.isFinite(pid) && Number.isFinite(bytes)) {
        currentPid = pid;
        result.set(pid, { footprintBytes: bytes, peakFootprintBytes: bytes });
      }
      continue;
    }
    if (currentPid === undefined) continue;
    const current = result.get(currentPid);
    if (!current) continue;

    const phys = /^\s*phys_footprint:\s+(\d+)\s+B/.exec(line);
    if (phys) {
      const bytes = Number(phys[1]);
      if (Number.isFinite(bytes)) {
        result.set(currentPid, {
          footprintBytes: bytes,
          peakFootprintBytes: Math.max(bytes, current.peakFootprintBytes),
        });
      }
      continue;
    }

    const peak = /^\s*phys_footprint_peak:\s+(\d+)\s+B/.exec(line);
    if (peak) {
      const peakBytes = Number(peak[1]);
      if (Number.isFinite(peakBytes)) {
        result.set(currentPid, {
          footprintBytes: current.footprintBytes,
          peakFootprintBytes: peakBytes,
        });
      }
    }
  }
  return result;
}

interface LsofUnixEntry {
  fd: string;
  device: string;
  name: string;
}

/**
 * Count open Unix domain sockets from Host daemon to local `herdr-core` using `lsof -U -a -p <hostDaemonPid>,<corePid> -Fpfdn`.
 * On macOS, unnamed client sockets report `n->0x<serverPcb>` rather than the socket file path, so we resolve peer PCBs from `corePid`.
 */
export function countHostDaemonCoreUnixSockets(params: {
  readonly lsofOutput: string;
  readonly hostDaemonPid: number;
  readonly corePid: number;
  readonly socketPaths: readonly string[];
}): UnixSocketCount {
  const pathSet = new Set(params.socketPaths.filter((p) => p.length > 0));
  const byPid = new Map<number, LsofUnixEntry[]>();

  let currentPid: number | undefined;
  let currentEntry: LsofUnixEntry | undefined;

  const commitEntry = () => {
    if (currentPid !== undefined && currentEntry !== undefined) {
      const list = byPid.get(currentPid) ?? [];
      list.push(currentEntry);
      byPid.set(currentPid, list);
    }
    currentEntry = undefined;
  };

  for (const line of params.lsofOutput.split("\n")) {
    if (!line) continue;
    const tag = line[0];
    const value = line.slice(1);
    if (tag === "p") {
      commitEntry();
      const pid = Number(value);
      currentPid = Number.isFinite(pid) ? pid : undefined;
    } else if (tag === "f") {
      commitEntry();
      currentEntry = { fd: value, device: "", name: "" };
    } else if (tag === "d" && currentEntry) {
      currentEntry.device = value;
    } else if (tag === "n" && currentEntry) {
      currentEntry.name = value;
    }
  }
  commitEntry();

  const coreEntries = byPid.get(params.corePid) ?? [];
  const hostDaemonEntries = byPid.get(params.hostDaemonPid) ?? [];

  const coreServerPcbs = new Set<string>();
  let coreBoundOrAcceptedSockets = 0;
  for (const entry of coreEntries) {
    if (pathSet.has(entry.name)) {
      coreBoundOrAcceptedSockets += 1;
      if (entry.device) coreServerPcbs.add(entry.device);
    }
  }

  let hostDaemonToCoreSockets = 0;
  for (const entry of hostDaemonEntries) {
    if (pathSet.has(entry.name)) {
      hostDaemonToCoreSockets += 1;
    } else if (entry.name.startsWith("->") && coreServerPcbs.has(entry.name.slice(2))) {
      hostDaemonToCoreSockets += 1;
    }
  }

  return {
    companionToCoreSockets: hostDaemonToCoreSockets,
    companionTotalUnixSockets: hostDaemonEntries.length,
    coreBoundOrAcceptedSockets,
  };
}

function summarizeSingleProcess(
  pid: number,
  metrics: readonly PsPidMetric[],
  footprint: FootprintPidMetric | undefined,
): SingleProcessResourceSummary {
  const cpu = summarizeCpuSamples(metrics.map((m) => m.cpuPercent));
  const rssStats = summarizeCpuSamples(metrics.map((m) => m.rssBytes / BYTES_PER_MIB));
  const physicalFootprintBytes =
    footprint?.footprintBytes ?? Math.round(rssStats.mean * BYTES_PER_MIB);
  const physicalFootprintPeakBytes =
    footprint?.peakFootprintBytes ?? Math.round(rssStats.peak * BYTES_PER_MIB);

  return {
    pid,
    cpu,
    rssMeanMiB: rssStats.mean,
    rssPeakMiB: rssStats.peak,
    physicalFootprintBytes,
    physicalFootprintPeakBytes,
    physicalFootprintMiB: physicalFootprintBytes / BYTES_PER_MIB,
    physicalFootprintPeakMiB: physicalFootprintPeakBytes / BYTES_PER_MIB,
  };
}

/** Summarize periodic CPU/RSS ticks and macOS Physical footprint snapshots across the four Sigo client processes. */
export function summarizeProcessResourceSamples(
  samples: readonly ProcessResourceTick[],
  footprints: ReadonlyMap<number, FootprintPidMetric>,
  pids: DesktopProcessMap,
): DesktopResourceSummary {
  if (samples.length === 0) {
    throw new Error("Cannot summarize process resource samples without at least one tick.");
  }

  const main = summarizeSingleProcess(
    pids.mainPid,
    samples.map((s) => s.main),
    footprints.get(pids.mainPid),
  );
  const renderer = summarizeSingleProcess(
    pids.rendererPid,
    samples.map((s) => s.renderer),
    footprints.get(pids.rendererPid),
  );
  const gpu = summarizeSingleProcess(
    pids.gpuPid,
    samples.map((s) => s.gpu),
    footprints.get(pids.gpuPid),
  );
  const hostDaemon = summarizeSingleProcess(
    pids.hostDaemonPid,
    samples.map((s) => s.companion),
    footprints.get(pids.hostDaemonPid),
  );

  const totalCpu = summarizeCpuSamples(
    samples.map(
      (s) => s.main.cpuPercent + s.renderer.cpuPercent + s.gpu.cpuPercent + s.companion.cpuPercent,
    ),
  );
  const totalRss = summarizeCpuSamples(
    samples.map(
      (s) =>
        (s.main.rssBytes + s.renderer.rssBytes + s.gpu.rssBytes + s.companion.rssBytes) /
        BYTES_PER_MIB,
    ),
  );
  const totalFootprintBytes =
    main.physicalFootprintBytes +
    renderer.physicalFootprintBytes +
    gpu.physicalFootprintBytes +
    hostDaemon.physicalFootprintBytes;
  const totalPeakFootprintBytes =
    main.physicalFootprintPeakBytes +
    renderer.physicalFootprintPeakBytes +
    gpu.physicalFootprintPeakBytes +
    hostDaemon.physicalFootprintPeakBytes;

  return {
    sampleCount: samples.length,
    main,
    renderer,
    gpu,
    companion: hostDaemon,
    totalClient: {
      cpu: totalCpu,
      rssMeanMiB: totalRss.mean,
      rssPeakMiB: totalRss.peak,
      physicalFootprintBytes: totalFootprintBytes,
      physicalFootprintPeakBytes: totalPeakFootprintBytes,
      physicalFootprintMiB: totalFootprintBytes / BYTES_PER_MIB,
      physicalFootprintPeakMiB: totalPeakFootprintBytes / BYTES_PER_MIB,
    },
  };
}

/** Diff `window.sigoPanelCommits` snapshots across `[t0, t1]` to compute Tab panel re-render commit rate. */
export function summarizePanelCommits(
  before: Readonly<Record<string, number>>,
  after: Readonly<Record<string, number>>,
  elapsedMs: number,
): PanelCommitSummary {
  const keys = new Set([...Object.keys(before), ...Object.keys(after)]);
  let totalCommitsDelta = 0;
  let distinctPanelsCommitted = 0;
  let maxSinglePanelCommitsDelta = 0;

  for (const key of keys) {
    const delta = Math.max(0, (after[key] ?? 0) - (before[key] ?? 0));
    if (delta > 0) {
      totalCommitsDelta += delta;
      distinctPanelsCommitted += 1;
      if (delta > maxSinglePanelCommitsDelta) {
        maxSinglePanelCommitsDelta = delta;
      }
    }
  }

  const durationSec = Math.max(0.001, elapsedMs / 1000);
  return {
    totalCommitsDelta,
    commitsPerSec: totalCommitsDelta / durationSec,
    distinctPanelsCommitted,
    maxSinglePanelCommitsDelta,
  };
}

/** Summarize WebGPU submissions, PerformanceObserver long tasks (> 50 ms), and rAF frame intervals over a workload window. */
export function summarizeStageWindow(params: {
  readonly elapsedMs: number;
  readonly submits: readonly StageSubmitSample[];
  readonly longTasks: readonly LongTaskSample[];
  readonly rafIntervals: readonly number[];
}): StageWindowSummary {
  const durationSec = Math.max(0.001, params.elapsedMs / 1000);
  const submitCallValues = params.submits.map((s) => s.submitCallMs);
  const gpuValues = params.submits.flatMap((s) => (s.gpuMs !== undefined ? [s.gpuMs] : []));
  const longDurations = params.longTasks.map((t) => t.duration);
  const longSummary = longDurations.length > 0 ? summarizeLatencies(longDurations) : null;

  return {
    durationMs: params.elapsedMs,
    submitCount: params.submits.length,
    submitsPerSec: params.submits.length / durationSec,
    submitCallCpuMs: submitCallValues.length > 0 ? summarizeLatencies(submitCallValues) : null,
    gpuWorkMs: gpuValues.length > 0 ? summarizeLatencies(gpuValues) : null,
    longTasks: {
      count: params.longTasks.length,
      over50MsCount: params.longTasks.filter((t) => t.duration >= 50).length,
      totalMs: longDurations.reduce((sum, d) => sum + d, 0),
      maxMs: longSummary?.max ?? 0,
      p95Ms: longSummary?.p95 ?? 0,
    },
    raf: {
      summaryMs: params.rafIntervals.length > 0 ? summarizeLatencies(params.rafIntervals) : null,
      longFramesOver16: params.rafIntervals.filter((v) => v > 16.7).length,
      longFramesOver33: params.rafIntervals.filter((v) => v > 33.3).length,
    },
  };
}

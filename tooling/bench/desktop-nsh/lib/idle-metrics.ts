// Per-role steady-state metric aggregation and macOS role PID attribution for ADR-0093.
import { execFileSync } from "node:child_process";

import type {
  IdleSteadyMeasurement,
  InstrumentationDelta,
  SteadyRoleMetrics,
  SteadyWindowServerMetrics,
} from "./idle-types.ts";
import { parseLsAppInfoWebKitHelpers, parsePsTimeTable } from "./metrics-parse.ts";
import type { QuietMetadata, QuietRuleMode } from "./metrics-types.ts";
import { sampleProcessUsage, type ProcessUsage } from "./process-usage.ts";
import { startQuietSampler, type QuietSamplerHandle } from "./quiet-guard.ts";
import {
  computeInstrumentationDelta,
  runtimeMetricsSnapshotSchema,
  ZERO_INSTRUMENTATION_DELTA,
  type RuntimeMetricsSnapshot,
} from "./runtime-metrics.ts";

const BYTES_PER_MIB = 1024 * 1024;

export const STEADY_ROLES = [
  "desktop",
  "hostDaemon",
  "core",
  "webkitHelpers",
  "ptyChildren",
] as const;
export type SteadyRole = (typeof STEADY_ROLES)[number];

export interface ProcessIdentityRow {
  readonly pid: number;
  readonly ppid: number;
  readonly comm: string;
}

export type RolePidSets = Record<SteadyRole, readonly number[]> & {
  readonly windowServer: readonly number[];
};

/** Resolves disjoint PID sets for each benchmark role from a `ps` process table. */
export function resolveRolePidSets(params: {
  readonly rows: readonly ProcessIdentityRow[];
  readonly appPids: readonly number[];
  readonly daemonPids: readonly number[];
  readonly corePids: readonly number[];
  readonly webkitHelperPids: readonly number[];
}): RolePidSets {
  const byPid = new Map(params.rows.map((row) => [row.pid, row]));
  const children = new Map<number, number[]>();
  for (const row of params.rows) {
    const list = children.get(row.ppid) ?? [];
    list.push(row.pid);
    children.set(row.ppid, list);
  }
  const descendants = (roots: readonly number[]): Set<number> => {
    const seen = new Set<number>();
    const queue = roots.filter((pid) => pid > 0);
    while (queue.length > 0) {
      const pid = queue.shift();
      if (pid === undefined || seen.has(pid)) continue;
      seen.add(pid);
      for (const child of children.get(pid) ?? []) queue.push(child);
    }
    return seen;
  };
  const claimed = new Set<number>();
  const take = (set: Set<number>): number[] => {
    const out: number[] = [];
    for (const pid of set) {
      if (claimed.has(pid)) continue;
      claimed.add(pid);
      out.push(pid);
    }
    return out.sort((a, b) => a - b);
  };
  const webkitHelpers = take(new Set(params.webkitHelperPids.filter((pid) => pid > 0)));
  const desktop = take(descendants(params.appPids));
  const hostDaemon = take(descendants(params.daemonPids));
  const core = take(new Set(params.corePids.filter((pid) => pid > 0)));
  const ptyChildren = take(descendants(params.corePids));
  const windowServer = params.rows
    .filter(
      (row) =>
        (row.comm.endsWith("/WindowServer") || row.comm === "WindowServer") &&
        !claimed.has(row.pid),
    )
    .map((row) => row.pid)
    .sort((a, b) => a - b);
  // Preserve roots that were not in the process table snapshot yet.
  for (const pid of params.corePids) {
    if (pid > 0 && !core.includes(pid) && !claimed.has(pid)) core.push(pid);
  }
  for (const pid of params.appPids) {
    if (pid > 0 && !desktop.includes(pid) && !claimed.has(pid) && !webkitHelpers.includes(pid)) {
      desktop.push(pid);
    }
  }
  void byPid;
  return { desktop, hostDaemon, core, webkitHelpers, ptyChildren, windowServer };
}

export interface SteadyTick {
  readonly atMs: number;
  readonly usageByRole: Readonly<Record<SteadyRole, ReadonlyMap<number, ProcessUsage>>>;
  readonly windowServerCpuPct: number;
  readonly windowServerCpuTimeSec: number;
}

function round(value: number, digits: number): number {
  const factor = 10 ** digits;
  return Math.round(value * factor) / factor;
}

function emptyUsage(): Record<SteadyRole, Map<number, ProcessUsage>> {
  return {
    desktop: new Map(),
    hostDaemon: new Map(),
    core: new Map(),
    webkitHelpers: new Map(),
    ptyChildren: new Map(),
  };
}

function computeRoleMetrics(
  role: SteadyRole,
  ticks: readonly SteadyTick[],
  durationSec: number,
): SteadyRoleMetrics {
  let previous = new Map<number, ProcessUsage>();
  let previousAtMs = ticks[0]?.atMs ?? 0;
  let cpuTimeSec = 0;
  let wakeups = 0;
  let peakCpuPct = 0;
  let maxProcessCount = 0;
  const footprintSamples: number[] = [];
  for (const tick of ticks) {
    const current = new Map(tick.usageByRole[role]);
    maxProcessCount = Math.max(maxProcessCount, current.size);
    let tickFootprintBytes = 0;
    for (const usage of current.values()) tickFootprintBytes += usage.physicalFootprintBytes;
    footprintSamples.push(tickFootprintBytes / BYTES_PER_MIB);
    let tickCpuSec = 0;
    let tickWakeups = 0;
    for (const [pid, usage] of current) {
      const prior = previous.get(pid);
      if (!prior) continue;
      const cpuDelta =
        Math.max(0, usage.userNs + usage.systemNs - (prior.userNs + prior.systemNs)) / 1e9;
      tickCpuSec += cpuDelta;
      tickWakeups += Math.max(0, usage.wakeups - prior.wakeups);
    }
    if (tick.atMs > previousAtMs) {
      const deltaSec = (tick.atMs - previousAtMs) / 1000;
      peakCpuPct = Math.max(peakCpuPct, (tickCpuSec / deltaSec) * 100);
    }
    cpuTimeSec += tickCpuSec;
    wakeups += tickWakeups;
    previous = current;
    previousAtMs = tick.atMs;
  }
  const safeDuration = Math.max(0.001, durationSec);
  const lastFootprint = footprintSamples[footprintSamples.length - 1] ?? 0;
  return {
    processCount: maxProcessCount,
    cpuTimeSec: round(cpuTimeSec, 2),
    cpuPercentMean: round((cpuTimeSec / safeDuration) * 100, 2),
    cpuPercentPeak: round(peakCpuPct, 2),
    wakeups,
    wakeupsPerMinute: round((wakeups / safeDuration) * 60, 2),
    physicalFootprintMiBMean: round(
      footprintSamples.length > 0
        ? footprintSamples.reduce((a, b) => a + b, 0) / footprintSamples.length
        : 0,
      1,
    ),
    physicalFootprintMiBMax: round(
      footprintSamples.length > 0 ? Math.max(...footprintSamples, 0) : 0,
      1,
    ),
    physicalFootprintMiBLatest: round(lastFootprint, 1),
  };
}

function computeWindowServerMetrics(ticks: readonly SteadyTick[]): SteadyWindowServerMetrics {
  if (ticks.length === 0) {
    return {
      cpuTimeSec: 0,
      cpuPercentMean: 0,
      cpuPercentPeak: 0,
      wakeups: null,
      wakeupsPerMinute: null,
      physicalFootprintMiBMean: null,
      physicalFootprintMiBMax: null,
    };
  }
  let cpuTimeSec = 0;
  let previousTime: number | undefined;
  const pcts: number[] = [];
  for (const tick of ticks) {
    pcts.push(tick.windowServerCpuPct);
    if (previousTime !== undefined) {
      cpuTimeSec += Math.max(0, tick.windowServerCpuTimeSec - previousTime);
    }
    previousTime = tick.windowServerCpuTimeSec;
  }
  return {
    cpuTimeSec: round(cpuTimeSec, 2),
    cpuPercentMean: round(pcts.reduce((a, b) => a + b, 0) / pcts.length, 2),
    cpuPercentPeak: round(Math.max(...pcts), 2),
    wakeups: null,
    wakeupsPerMinute: null,
    physicalFootprintMiBMean: null,
    physicalFootprintMiBMax: null,
  };
}

/** Aggregates steady ticks, quiet metadata, and runtime metrics deltas into one measurement. */
export function computeSteadyMeasurement(params: {
  readonly durationSec: number;
  readonly warmupSec: number;
  readonly ticks: readonly SteadyTick[];
  readonly quiet: QuietMetadata;
  readonly instrumentationDelta: InstrumentationDelta;
}): IdleSteadyMeasurement {
  const roles = {} as Record<SteadyRole, SteadyRoleMetrics>;
  for (const role of STEADY_ROLES) {
    roles[role] = computeRoleMetrics(role, params.ticks, params.durationSec);
  }
  return {
    durationSec: round(params.durationSec, 2),
    warmupSec: params.warmupSec,
    sampleCount: params.ticks.length,
    roles: {
      desktop: roles.desktop,
      hostDaemon: roles.hostDaemon,
      core: roles.core,
      webkitHelpers: roles.webkitHelpers,
      ptyChildren: roles.ptyChildren,
      windowServer: computeWindowServerMetrics(params.ticks),
    },
    external: {
      cpuPercentMean: params.quiet.externalCpuMean,
      cpuPercentMax: params.quiet.externalCpuMax,
    },
    instrumentationDelta: params.instrumentationDelta,
    quiet: params.quiet,
  };
}

function discoverWebKitPids(appName: string): number[] {
  try {
    const raw = execFileSync("lsappinfo", ["list"], { encoding: "utf8" });
    return parseLsAppInfoWebKitHelpers(raw, appName).map((helper) => helper.pid);
  } catch {
    return [];
  }
}

function readPsRows() {
  const raw = execFileSync("ps", ["-Ao", "pid=,ppid=,pcpu=,time=,rss=,comm="], {
    encoding: "utf8",
    maxBuffer: 16 * 1024 * 1024,
  });
  return parsePsTimeTable(raw);
}

export interface SteadyWindowOptions {
  readonly durationSec: number;
  readonly warmupSec: number;
  readonly intervalMs?: number;
  readonly resolveAppPids: () => number[];
  readonly daemonPids: readonly number[];
  readonly corePids: readonly number[];
  readonly webkitAppName?: string;
  readonly initialLoadBefore?: number;
  readonly ruleMode: QuietRuleMode;
  readonly readRuntimeMetrics?: () => Promise<RuntimeMetricsSnapshot>;
  readonly maxLoad?: number;
}

async function readRuntimeMetricsSafe(
  reader?: () => Promise<RuntimeMetricsSnapshot>,
): Promise<RuntimeMetricsSnapshot | undefined> {
  if (!reader) return undefined;
  try {
    return runtimeMetricsSnapshotSchema.parse(await reader());
  } catch {
    return undefined;
  }
}

/** Warm-settle then measure a steady window with per-role CPU/wakeup/memory attribution. */
export async function sampleSteadyWindow(
  options: SteadyWindowOptions,
): Promise<IdleSteadyMeasurement> {
  if (options.warmupSec > 0) {
    await new Promise((resolveWarmup) => setTimeout(resolveWarmup, options.warmupSec * 1000));
  }
  await new Promise((resolve) => setTimeout(resolve, 250));
  const beforeMetrics = await readRuntimeMetricsSafe(options.readRuntimeMetrics);
  const quiet: QuietSamplerHandle = startQuietSampler({
    roles: {
      appPids: options.resolveAppPids(),
      daemonPids: options.daemonPids,
      corePids: options.corePids,
    },
    ruleMode: options.ruleMode,
    intervalMs: 1_000,
    ...(options.initialLoadBefore !== undefined && {
      initialLoadBefore: options.initialLoadBefore,
    }),
    ...(options.maxLoad !== undefined && {
      options: { maxLoadBefore: options.maxLoad, maxLoadDuring: options.maxLoad },
    }),
  });
  const ticks: SteadyTick[] = [];
  const startedAt = Date.now();
  const intervalMs = options.intervalMs ?? 1_000;
  let quietMetadata: QuietMetadata | undefined;
  try {
    for (;;) {
      const now = Date.now();
      const elapsed = now - startedAt;
      const rows = readPsRows();
      const webkitHelperPids = options.webkitAppName
        ? discoverWebKitPids(options.webkitAppName)
        : [];
      const sets = resolveRolePidSets({
        rows,
        appPids: options.resolveAppPids(),
        daemonPids: options.daemonPids,
        corePids: options.corePids,
        webkitHelperPids,
      });
      const allPids = [
        ...sets.desktop,
        ...sets.hostDaemon,
        ...sets.core,
        ...sets.webkitHelpers,
        ...sets.ptyChildren,
      ];
      const usage = sampleProcessUsage(allPids);
      const usageByRole = emptyUsage();
      const assign = (role: SteadyRole, pids: readonly number[]) => {
        for (const pid of pids) {
          const entry = usage.get(pid);
          if (entry) usageByRole[role].set(pid, entry);
        }
      };
      assign("desktop", sets.desktop);
      assign("hostDaemon", sets.hostDaemon);
      assign("core", sets.core);
      assign("webkitHelpers", sets.webkitHelpers);
      assign("ptyChildren", sets.ptyChildren);
      let windowServerCpuPct = 0;
      let windowServerCpuTimeSec = 0;
      for (const row of rows) {
        if (row.pid === sets.windowServer[0]) {
          windowServerCpuPct = row.cpuPct;
          windowServerCpuTimeSec = row.cpuTimeSec;
          break;
        }
      }
      ticks.push({
        atMs: elapsed,
        usageByRole,
        windowServerCpuPct,
        windowServerCpuTimeSec,
      });
      if (elapsed >= options.durationSec * 1_000) break;
      await new Promise((resolveTick) =>
        setTimeout(
          resolveTick,
          Math.min(intervalMs, Math.max(50, options.durationSec * 1_000 - elapsed)),
        ),
      );
    }
  } finally {
    quietMetadata = await quiet.stop();
  }
  const afterMetrics = await readRuntimeMetricsSafe(options.readRuntimeMetrics);
  const lastAt = ticks[ticks.length - 1]?.atMs ?? 0;
  const durationSec = Math.max(0.001, lastAt / 1000);
  const instrumentationDelta =
    beforeMetrics && afterMetrics
      ? computeInstrumentationDelta(beforeMetrics, afterMetrics)
      : ZERO_INSTRUMENTATION_DELTA;
  return computeSteadyMeasurement({
    durationSec,
    warmupSec: options.warmupSec,
    ticks,
    quiet: quietMetadata ?? (await quiet.stop()),
    instrumentationDelta,
  });
}

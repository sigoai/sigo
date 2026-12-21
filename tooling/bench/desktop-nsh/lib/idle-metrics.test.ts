import { describe, expect, it } from "vitest";

import { computeSteadyMeasurement, resolveRolePidSets, type SteadyTick } from "./idle-metrics.ts";
import type { QuietMetadata } from "./metrics-types.ts";
import type { ProcessUsage } from "./process-usage.ts";
import { ZERO_INSTRUMENTATION_DELTA } from "./runtime-metrics.ts";

const QUIET: QuietMetadata = {
  loadBefore: 2.1,
  loadDuringMean: 2.2,
  loadDuringMax: 2.5,
  loadAfter: 2.0,
  sampleCount: 5,
  externalCpuMean: 80,
  externalCpuMax: 120,
  ownCpuMean: 10,
  ownCpuMax: 12,
  ruleMode: "strict",
  valid: true,
  violations: [],
};

function usage(
  pid: number,
  userNs: number,
  systemNs: number,
  wakeups: number,
  mib: number,
): ProcessUsage {
  return {
    pid,
    userNs,
    systemNs,
    interruptWakeups: wakeups,
    packageIdleWakeups: 0,
    wakeups,
    physicalFootprintBytes: mib * 1024 * 1024,
    residentBytes: mib * 2 * 1024 * 1024,
    pageins: 0,
    diskReadBytes: 0,
    diskWriteBytes: 0,
    logicalWrites: 0,
  };
}

function tick(
  atMs: number,
  roles: Partial<
    Record<
      SteadyTick["usageByRole"] extends Record<infer K, unknown> ? K : never,
      [number, ProcessUsage][]
    >
  >,
  wsCpuPct = 4,
  wsCpuTimeSec = 10,
): SteadyTick {
  const usageByRole = {
    desktop: new Map<number, ProcessUsage>(),
    hostDaemon: new Map<number, ProcessUsage>(),
    core: new Map<number, ProcessUsage>(),
    webkitHelpers: new Map<number, ProcessUsage>(),
    ptyChildren: new Map<number, ProcessUsage>(),
  };
  for (const [role, entries] of Object.entries(roles)) {
    const map = usageByRole[role as keyof typeof usageByRole];
    for (const [pid, entry] of entries ?? []) map.set(pid, entry);
  }
  return {
    atMs,
    usageByRole,
    windowServerCpuPct: wsCpuPct,
    windowServerCpuTimeSec: wsCpuTimeSec,
  };
}

describe("idle-metrics role attribution", () => {
  it("assigns disjoint role PID sets including WebKit, PTY children, and WindowServer", () => {
    const rows = [
      { pid: 10, ppid: 1, comm: "/Applications/Sigo.app/Contents/MacOS/Sigo" },
      { pid: 11, ppid: 10, comm: "Sigo Helper" },
      { pid: 20, ppid: 1, comm: "/repo/sigo" },
      { pid: 30, ppid: 1, comm: "/opt/hc" },
      { pid: 31, ppid: 30, comm: "/bin/zsh" },
      { pid: 32, ppid: 31, comm: "/usr/bin/python3" },
      { pid: 40, ppid: 1, comm: "Sigo Web Content" },
      { pid: 420, ppid: 1, comm: "/System/Library/Frameworks/WindowServer" },
    ];
    const sets = resolveRolePidSets({
      rows,
      appPids: [10],
      daemonPids: [20],
      corePids: [30],
      webkitHelperPids: [40],
    });
    expect(sets.desktop).toEqual([10, 11]);
    expect(sets.hostDaemon).toEqual([20]);
    expect(sets.core).toEqual([30]);
    expect(sets.ptyChildren).toEqual([31, 32]);
    expect(sets.webkitHelpers).toEqual([40]);
    expect(sets.windowServer).toEqual([420]);
  });

  it("aggregates CPU time, wakeups, and physical footprint per role over a steady window", () => {
    const ticks = [
      tick(0, {
        desktop: [[10, usage(10, 1_000_000_000, 500_000_000, 10, 100)]],
        hostDaemon: [[20, usage(20, 100_000_000, 100_000_000, 4, 8)]],
        core: [[30, usage(30, 200_000_000, 100_000_000, 6, 12)]],
        webkitHelpers: [[40, usage(40, 50_000_000, 0, 2, 60)]],
        ptyChildren: [[31, usage(31, 10_000_000, 0, 1, 4)]],
      }),
      tick(
        5_000,
        {
          desktop: [[10, usage(10, 1_500_000_000, 1_000_000_000, 40, 120)]],
          hostDaemon: [[20, usage(20, 150_000_000, 150_000_000, 24, 10)]],
          core: [[30, usage(30, 300_000_000, 200_000_000, 16, 14)]],
          webkitHelpers: [[40, usage(40, 100_000_000, 50_000_000, 12, 80)]],
          ptyChildren: [[31, usage(31, 210_000_000, 0, 11, 6)]],
        },
        6,
        12,
      ),
    ];
    const measurement = computeSteadyMeasurement({
      durationSec: 5,
      warmupSec: 10,
      ticks,
      quiet: QUIET,
      instrumentationDelta: ZERO_INSTRUMENTATION_DELTA,
    });
    expect(measurement.sampleCount).toBe(2);
    expect(measurement.roles.desktop.cpuTimeSec).toBeCloseTo(1.0, 2);
    expect(measurement.roles.desktop.cpuPercentMean).toBeCloseTo(20, 1);
    expect(measurement.roles.desktop.cpuPercentPeak).toBeCloseTo(20, 1);
    expect(measurement.roles.desktop.wakeups).toBe(30);
    expect(measurement.roles.desktop.wakeupsPerMinute).toBeCloseTo(360, 1);
    expect(measurement.roles.desktop.physicalFootprintMiBMean).toBeCloseTo(110, 1);
    expect(measurement.roles.desktop.physicalFootprintMiBMax).toBeCloseTo(120, 1);
    expect(measurement.roles.desktop.physicalFootprintMiBLatest).toBeCloseTo(120, 1);
    expect(measurement.roles.hostDaemon.cpuPercentMean).toBeCloseTo(2, 1);
    expect(measurement.roles.hostDaemon.wakeups).toBe(20);
    expect(measurement.roles.core.cpuTimeSec).toBeCloseTo(0.2, 2);
    expect(measurement.roles.webkitHelpers.cpuTimeSec).toBeCloseTo(0.1, 2);
    expect(measurement.roles.webkitHelpers.physicalFootprintMiBLatest).toBeCloseTo(80, 1);
    expect(measurement.roles.ptyChildren.wakeups).toBe(10);
    expect(measurement.roles.windowServer.cpuPercentMean).toBeCloseTo(5, 1);
    expect(measurement.roles.windowServer.cpuPercentPeak).toBeCloseTo(6, 1);
    expect(measurement.roles.windowServer.cpuTimeSec).toBeCloseTo(2, 1);
    expect(measurement.roles.windowServer.wakeups).toBeNull();
    expect(measurement.external.cpuPercentMean).toBe(80);
  });

  it("reports zero metrics when no process samples are present", () => {
    const measurement = computeSteadyMeasurement({
      durationSec: 300,
      warmupSec: 15,
      ticks: [tick(0, {}, 0, 0)],
      quiet: QUIET,
      instrumentationDelta: ZERO_INSTRUMENTATION_DELTA,
    });
    expect(measurement.durationSec).toBe(300);
    expect(measurement.roles.desktop.processCount).toBe(0);
    expect(measurement.roles.desktop.wakeups).toBe(0);
    expect(measurement.roles.windowServer.cpuPercentMean).toBe(0);
  });
});

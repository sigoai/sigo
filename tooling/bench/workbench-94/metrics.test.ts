import { describe, expect, it } from "vitest";

import {
  countHostDaemonCoreUnixSockets,
  parseFootprintBytesOutput,
  parsePsPidMetrics,
  resolveDesktopProcessMap,
  summarizePanelCommits,
  summarizeProcessResourceSamples,
  summarizeStageWindow,
} from "./metrics.ts";

describe("metrics", () => {
  it("resolves Electron Main, Renderer, GPU, and Sigo Host daemon UtilityProcess PIDs", () => {
    const map = resolveDesktopProcessMap([
      { pid: 1001, type: "Browser" },
      { pid: 1002, type: "GPU" },
      { pid: 1003, type: "Tab" },
      { pid: 1004, type: "Utility", serviceName: "Network Service" },
      { pid: 1005, type: "Utility", serviceName: "Sigo Host daemon", name: "Sigo Host daemon" },
    ]);

    expect(map).toEqual({
      mainPid: 1001,
      rendererPid: 1003,
      gpuPid: 1002,
      hostDaemonPid: 1005,
      allClientPids: [1001, 1003, 1002, 1005],
    });

    expect(() =>
      resolveDesktopProcessMap([
        { pid: 1001, type: "Browser" },
        { pid: 1002, type: "GPU" },
        { pid: 1003, type: "Tab" },
      ]),
    ).toThrow(/Host daemon/i);
  });

  it("parses ps CPU/RSS and macOS footprint Physical footprint bytes across multiple PIDs", () => {
    const psMap = parsePsPidMetrics(" 1001   4.5   81920\n 1003 147.9  524288\n");
    expect(psMap.get(1001)).toEqual({
      cpuPercent: 4.5,
      rssBytes: 81920 * 1024,
    });
    expect(psMap.get(1003)).toEqual({
      cpuPercent: 147.9,
      rssBytes: 524288 * 1024,
    });

    const footprintRaw = [
      "======================================================================",
      "Electron Helper (Renderer) [1003]: 64-bit    Footprint: 838860800 B (16384 bytes per page)",
      "======================================================================",
      "",
      "Auxiliary data:",
      "    phys_footprint: 838860800 B",
      "    phys_footprint_peak: 943718400 B",
      "",
      "======================================================================",
      "Electron Helper [1005]: 64-bit    Footprint: 134217728 B (16384 bytes per page)",
      "======================================================================",
      "",
      "Auxiliary data:",
      "    phys_footprint: 134217728 B",
      "    phys_footprint_peak: 150994944 B",
      "",
      "======================================================================",
      "Summary Footprint: 973078528 B",
      "======================================================================",
    ].join("\n");

    const fpMap = parseFootprintBytesOutput(footprintRaw);
    expect(fpMap.get(1003)).toEqual({
      footprintBytes: 838_860_800,
      peakFootprintBytes: 943_718_400,
    });
    expect(fpMap.get(1005)).toEqual({
      footprintBytes: 134_217_728,
      peakFootprintBytes: 150_994_944,
    });
  });

  it("counts Host daemon Unix domain sockets connected to local herdr-core via macOS peer PCB pointers", () => {
    const sockPath = "/private/tmp/sigo-wb94/host/herdr-core/default.sock";
    const lsofOutput = [
      "p2000",
      "f3",
      "d0x1111",
      `n${sockPath}`,
      "f8",
      "d0x2222",
      `n${sockPath}`,
      "f9",
      "d0x3333",
      `n${sockPath}`,
      "p1005",
      "f12",
      "d0xaaaa",
      "n->0x2222",
      "f13",
      "d0xbbbb",
      "n->0x3333",
      "f14",
      "d0xcccc",
      "n->0x9999",
    ].join("\n");

    const counts = countHostDaemonCoreUnixSockets({
      lsofOutput,
      hostDaemonPid: 1005,
      corePid: 2000,
      socketPaths: ["/tmp/sigo-wb94/host/herdr-core/default.sock", sockPath],
    });

    expect(counts).toEqual({
      companionToCoreSockets: 2,
      companionTotalUnixSockets: 3,
      coreBoundOrAcceptedSockets: 3,
    });
  });

  it("summarizes per-process CPU mean/peak, RSS, Physical footprint, panel commit rates, and stage timings", () => {
    const mib = 1024 * 1024;
    const summary = summarizeProcessResourceSamples(
      [
        {
          atMs: 0,
          main: { cpuPercent: 4, rssBytes: 100 * mib },
          renderer: { cpuPercent: 120, rssBytes: 500 * mib },
          gpu: { cpuPercent: 10, rssBytes: 300 * mib },
          companion: { cpuPercent: 16, rssBytes: 120 * mib },
        },
        {
          atMs: 500,
          main: { cpuPercent: 6, rssBytes: 110 * mib },
          renderer: { cpuPercent: 160, rssBytes: 600 * mib },
          gpu: { cpuPercent: 14, rssBytes: 320 * mib },
          companion: { cpuPercent: 20, rssBytes: 130 * mib },
        },
      ],
      new Map([
        [1001, { footprintBytes: 90 * mib, peakFootprintBytes: 95 * mib }],
        [1003, { footprintBytes: 580 * mib, peakFootprintBytes: 640 * mib }],
        [1002, { footprintBytes: 420 * mib, peakFootprintBytes: 450 * mib }],
        [1005, { footprintBytes: 115 * mib, peakFootprintBytes: 125 * mib }],
      ]),
      {
        mainPid: 1001,
        rendererPid: 1003,
        gpuPid: 1002,
        hostDaemonPid: 1005,
        allClientPids: [1001, 1003, 1002, 1005],
      },
    );

    expect(summary.renderer.cpu).toEqual({ n: 2, mean: 140, peak: 160, min: 120 });
    expect(summary.companion.cpu).toEqual({ n: 2, mean: 18, peak: 20, min: 16 });
    expect(summary.totalClient.cpu).toEqual({ n: 2, mean: 175, peak: 200, min: 150 });
    expect(summary.renderer.physicalFootprintMiB).toBe(580);
    expect(summary.renderer.physicalFootprintPeakMiB).toBe(640);
    expect(summary.totalClient.physicalFootprintMiB).toBe(90 + 580 + 420 + 115);

    const commits = summarizePanelCommits(
      { "s1:t1": 2, "s1:t2": 1, "s2:t1": 1 },
      { "s1:t1": 52, "s1:t2": 51, "s2:t1": 51 },
      2_000,
    );
    expect(commits).toEqual({
      totalCommitsDelta: 150,
      commitsPerSec: 75,
      distinctPanelsCommitted: 3,
      maxSinglePanelCommitsDelta: 50,
    });

    const stage = summarizeStageWindow({
      elapsedMs: 2_000,
      submits: [
        { at: 10, submitCallMs: 0.4, gpuMs: 1.2 },
        { at: 20, submitCallMs: 0.6, gpuMs: 1.8 },
      ],
      longTasks: [
        { at: 100, duration: 62 },
        { at: 300, duration: 88 },
      ],
      rafIntervals: [8.3, 8.4, 24.0, 41.2],
    });
    expect(stage.submitCount).toBe(2);
    expect(stage.submitsPerSec).toBe(1);
    expect(stage.longTasks).toEqual({
      count: 2,
      over50MsCount: 2,
      totalMs: 150,
      maxMs: 88,
      p95Ms: 88,
    });
    expect(stage.raf.longFramesOver16).toBe(2);
    expect(stage.raf.longFramesOver33).toBe(1);
  });
});

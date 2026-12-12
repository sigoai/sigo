import { describe, expect, it } from "vitest";

import { renderWorkbench94ComparisonMarkdown } from "./compare.ts";
import type { Workbench94Report, WorkloadMeasurement } from "./report.ts";

function makeProc(pid: number, cpuMean: number, cpuPeak: number, fpMiB: number, peakFpMiB = fpMiB) {
  return {
    pid,
    cpu: { n: 16, mean: cpuMean, peak: cpuPeak, min: Math.max(0, cpuMean - 1) },
    rssMeanMiB: fpMiB,
    rssPeakMiB: peakFpMiB,
    physicalFootprintBytes: fpMiB * 1024 * 1024,
    physicalFootprintPeakBytes: peakFpMiB * 1024 * 1024,
    physicalFootprintMiB: fpMiB,
    physicalFootprintPeakMiB: peakFpMiB,
  };
}

function makeWorkload(params: {
  id: WorkloadMeasurement["id"];
  rendererCpuMean: number;
  rendererCpuPeak: number;
  gpuCpuMean: number;
  hostDaemonCpuMean: number;
  mainCpuMean: number;
  totalCpuMean: number;
  totalCpuPeak: number;
  rendererFpMiB: number;
  gpuFpMiB: number;
  hostDaemonFpMiB: number;
  totalFpMiB: number;
  sockets: number;
  panelCommitsPerSec: number;
  panelsCommitted: number;
  longTasksOver50: number;
  longTaskMaxMs: number;
  rafOver16: number;
  rafOver33: number;
  submitsPerSec: number;
  keySubmitP95: number;
  k2p120P50: number;
  k2p120P95: number;
  k2p60P50: number;
  k2p60P95: number;
  k2p60Misses?: number;
  cjkPassed?: boolean;
}): WorkloadMeasurement {
  const k2p60Misses = params.k2p60Misses ?? 0;
  return {
    id: params.id,
    steadyDurationMs: 8_000,
    effectiveRates: {
      durationSec: 8,
      neighborFramesDelta: params.id === "neighbor-10hz" ? 80 : 0,
      neighborBytesDelta: params.id === "neighbor-10hz" ? 8_192 : 0,
      neighborFramesPerSec: params.id === "neighbor-10hz" ? 10 : 0,
      neighborBytesPerSec: params.id === "neighbor-10hz" ? 1_024 : 0,
      neighborMiBPerSec: params.id === "neighbor-cjk-flood" ? 16.4 : 0,
      agentTitleEventsDelta: params.id === "agent-title-churn" ? 400 : 0,
      agentTitleEventsPerSec: params.id === "agent-title-churn" ? 50 : 0,
    },
    processes: {
      sampleCount: 16,
      main: makeProc(101, params.mainCpuMean, params.mainCpuMean + 1, 90),
      renderer: makeProc(102, params.rendererCpuMean, params.rendererCpuPeak, params.rendererFpMiB),
      gpu: makeProc(103, params.gpuCpuMean, params.gpuCpuMean + 2, params.gpuFpMiB),
      companion: makeProc(
        104,
        params.hostDaemonCpuMean,
        params.hostDaemonCpuMean + 2,
        params.hostDaemonFpMiB,
      ),
      totalClient: {
        cpu: {
          n: 16,
          mean: params.totalCpuMean,
          peak: params.totalCpuPeak,
          min: Math.max(0, params.totalCpuMean - 2),
        },
        rssMeanMiB: params.totalFpMiB,
        rssPeakMiB: params.totalFpMiB + 20,
        physicalFootprintBytes: params.totalFpMiB * 1024 * 1024,
        physicalFootprintPeakBytes: (params.totalFpMiB + 20) * 1024 * 1024,
        physicalFootprintMiB: params.totalFpMiB,
        physicalFootprintPeakMiB: params.totalFpMiB + 20,
      },
    },
    unixSockets: {
      companionToCoreSockets: params.sockets,
      companionTotalUnixSockets: params.sockets + 2,
      coreBoundOrAcceptedSockets: params.sockets + 1,
    },
    panelCommits: {
      totalCommitsDelta: Math.round(params.panelCommitsPerSec * 8),
      commitsPerSec: params.panelCommitsPerSec,
      distinctPanelsCommitted: params.panelsCommitted,
      maxSinglePanelCommitsDelta: params.panelCommitsPerSec > 0 ? 400 : 0,
    },
    stage: {
      durationMs: 8_000,
      submitCount: Math.round(params.submitsPerSec * 8),
      submitsPerSec: params.submitsPerSec,
      submitCallCpuMs: null,
      gpuWorkMs: null,
      longTasks: {
        count: params.longTasksOver50,
        over50MsCount: params.longTasksOver50,
        totalMs: params.longTasksOver50 * params.longTaskMaxMs,
        maxMs: params.longTaskMaxMs,
        p95Ms: params.longTaskMaxMs,
      },
      raf: {
        summaryMs: null,
        longFramesOver16: params.rafOver16,
        longFramesOver33: params.rafOver33,
      },
    },
    keyStages: {
      samplesAttempted: 40,
      samplesHit: 40,
      keydownToGpuSubmitMs: {
        n: 40,
        min: 4,
        max: params.keySubmitP95 + 4,
        mean: 8,
        p50: 7.5,
        p95: params.keySubmitP95,
        p99: params.keySubmitP95 + 4,
      },
      keydownToGpuDoneMs: null,
      keydownToNextRafMs: null,
    },
    keyToPixel: [
      {
        requestedHz: 120,
        actualDisplayHz: 120,
        display: "Built-in Retina Display",
        matchedPhysicalDisplay: true,
        hits: 60,
        misses: 0,
        unstable: 0,
        p50Ms: params.k2p120P50,
        p95Ms: params.k2p120P95,
        p99Ms: params.k2p120P95 + 4,
        meanMs: params.k2p120P50 + 1,
        minMs: 13,
        maxMs: params.k2p120P95 + 4,
      },
      {
        requestedHz: 60,
        actualDisplayHz: 60,
        display: "DELL U2421E (1)",
        matchedPhysicalDisplay: true,
        hits: 60 - k2p60Misses,
        misses: k2p60Misses,
        unstable: 0,
        p50Ms: params.k2p60P50,
        p95Ms: params.k2p60P95,
        p99Ms: params.k2p60P95 + 10,
        meanMs: params.k2p60P50 + 2,
        minMs: 20,
        maxMs: params.k2p60P95 + 10,
      },
    ],
    foregroundCjkCheck:
      params.cjkPassed === undefined
        ? null
        : {
            token: "SIGO_CJK_OK",
            ptyMatched: params.cjkPassed,
            screenMatched: params.cjkPassed,
            imePreeditVerified: params.cjkPassed,
            passed: params.cjkPassed,
          },
  };
}

function makeReport(
  ticket: string,
  commit: string,
  workloads: readonly WorkloadMeasurement[],
): Workbench94Report {
  return {
    schemaVersion: 1,
    ticket,
    mode: "formal",
    measuredAt: "2026-12-08T10:00:00.000Z",
    env: {
      machine: "Mac14,10",
      chip: "Apple M2 Pro",
      os: "macOS 27.2.1 (26B131)",
      hcVersion: "hc 0.1.23",
      electronVersion: "45.4.1",
      sigoCommit: commit,
      windowPt: { width: 1440, height: 900 },
      retinaDisplay: {
        name: "Built-in Retina Display",
        refreshHz: 120,
        scaleFactor: 2,
      },
      connectedDisplays: [
        {
          name: "Built-in Retina Display",
          refreshHz: 120,
          scaleFactor: 2,
          x: 0,
          y: 0,
          width: 1728,
          height: 1117,
        },
      ],
    },
    topology: {
      configured: {
        localSpaces: 9,
        localTabs: 40,
        localMountedPanes: 90,
        localMountedLivePanes: 90,
        localMountedFinishedPanes: 0,
        localLiveTerminals: 90,
        localFinishedTerminals: 60,
        localTotalTerminals: 150,
        remoteSpaces: 1,
        remoteTabs: 4,
        remoteMountedPanes: 4,
        totalSpaces: 10,
        totalMountedTabs: 44,
        totalMountedPanes: 94,
        backgroundAgentPanes: 5,
      },
      verifiedDom: {
        mountedTabPanels: 44,
        mountedSurfaceCanvases: 94,
        windowInnerPt: { width: 1440, height: 900 },
        devicePixelRatio: 2,
      },
    },
    workloads: [...workloads],
  };
}

describe("renderWorkbench94ComparisonMarkdown", () => {
  it("renders before/after CPU, memory, Unix socket, React commit, and key-to-pixel deltas with independent percentages", () => {
    const before = makeReport("SIGO-458", "1d4f394c3", [
      makeWorkload({
        id: "idle",
        rendererCpuMean: 6.6,
        rendererCpuPeak: 18.5,
        gpuCpuMean: 0.6,
        hostDaemonCpuMean: 0.2,
        mainCpuMean: 1.1,
        totalCpuMean: 8.6,
        totalCpuPeak: 20.3,
        rendererFpMiB: 935,
        gpuFpMiB: 351,
        hostDaemonFpMiB: 126,
        totalFpMiB: 1502,
        sockets: 186,
        panelCommitsPerSec: 0,
        panelsCommitted: 0,
        longTasksOver50: 0,
        longTaskMaxMs: 0,
        rafOver16: 2,
        rafOver33: 0,
        submitsPerSec: 0,
        keySubmitP95: 13.8,
        k2p120P50: 20.5,
        k2p120P95: 26.9,
        k2p60P50: 34.1,
        k2p60P95: 41.8,
      }),
      makeWorkload({
        id: "agent-title-churn",
        rendererCpuMean: 133.5,
        rendererCpuPeak: 151.9,
        gpuCpuMean: 5.7,
        hostDaemonCpuMean: 9.3,
        mainCpuMean: 2.1,
        totalCpuMean: 150.6,
        totalCpuPeak: 175.2,
        rendererFpMiB: 1031,
        gpuFpMiB: 241,
        hostDaemonFpMiB: 121,
        totalFpMiB: 1467,
        sockets: 186,
        panelCommitsPerSec: 2015.8,
        panelsCommitted: 40,
        longTasksOver50: 7,
        longTaskMaxMs: 99.0,
        rafOver16: 150,
        rafOver33: 74,
        submitsPerSec: 50.5,
        keySubmitP95: 60.1,
        k2p120P50: 20.1,
        k2p120P95: 63.7,
        k2p60P50: 34.5,
        k2p60P95: 368.2,
        k2p60Misses: 6,
      }),
      makeWorkload({
        id: "neighbor-cjk-flood",
        rendererCpuMean: 54.1,
        rendererCpuPeak: 82.1,
        gpuCpuMean: 19.3,
        hostDaemonCpuMean: 51.4,
        mainCpuMean: 1.4,
        totalCpuMean: 126.3,
        totalCpuPeak: 161.7,
        rendererFpMiB: 1076,
        gpuFpMiB: 240,
        hostDaemonFpMiB: 157,
        totalFpMiB: 1549,
        sockets: 186,
        panelCommitsPerSec: 0,
        panelsCommitted: 0,
        longTasksOver50: 0,
        longTaskMaxMs: 0,
        rafOver16: 1,
        rafOver33: 1,
        submitsPerSec: 102.1,
        keySubmitP95: 12.4,
        k2p120P50: 16.8,
        k2p120P95: 29.5,
        k2p60P50: 181.1,
        k2p60P95: 198.1,
        cjkPassed: true,
      }),
    ]);

    const after: Workbench94Report = {
      ...makeReport("SIGO-463", "c4ce8ef9b", [
        makeWorkload({
          id: "idle",
          rendererCpuMean: 1.8,
          rendererCpuPeak: 4.0,
          gpuCpuMean: 0.4,
          hostDaemonCpuMean: 0.1,
          mainCpuMean: 0.5,
          totalCpuMean: 2.8,
          totalCpuPeak: 6.1,
          rendererFpMiB: 540,
          gpuFpMiB: 140,
          hostDaemonFpMiB: 92,
          totalFpMiB: 852,
          sockets: 2,
          panelCommitsPerSec: 0,
          panelsCommitted: 0,
          longTasksOver50: 0,
          longTaskMaxMs: 0,
          rafOver16: 0,
          rafOver33: 0,
          submitsPerSec: 0,
          keySubmitP95: 11.2,
          k2p120P50: 19.8,
          k2p120P95: 25.4,
          k2p60P50: 33.4,
          k2p60P95: 40.9,
        }),
        makeWorkload({
          id: "agent-title-churn",
          rendererCpuMean: 4.5,
          rendererCpuPeak: 9.2,
          gpuCpuMean: 0.5,
          hostDaemonCpuMean: 1.2,
          mainCpuMean: 0.6,
          totalCpuMean: 6.8,
          totalCpuPeak: 12.4,
          rendererFpMiB: 548,
          gpuFpMiB: 140,
          hostDaemonFpMiB: 94,
          totalFpMiB: 862,
          sockets: 2,
          panelCommitsPerSec: 0,
          panelsCommitted: 0,
          longTasksOver50: 0,
          longTaskMaxMs: 0,
          rafOver16: 0,
          rafOver33: 0,
          submitsPerSec: 0,
          keySubmitP95: 12.1,
          k2p120P50: 19.9,
          k2p120P95: 25.7,
          k2p60P50: 33.8,
          k2p60P95: 41.2,
          k2p60Misses: 0,
        }),
        makeWorkload({
          id: "neighbor-cjk-flood",
          rendererCpuMean: 42.0,
          rendererCpuPeak: 65.0,
          gpuCpuMean: 18.0,
          hostDaemonCpuMean: 34.0,
          mainCpuMean: 1.1,
          totalCpuMean: 95.1,
          totalCpuPeak: 128.0,
          rendererFpMiB: 620,
          gpuFpMiB: 145,
          hostDaemonFpMiB: 115,
          totalFpMiB: 960,
          sockets: 2,
          panelCommitsPerSec: 0,
          panelsCommitted: 0,
          longTasksOver50: 0,
          longTaskMaxMs: 0,
          rafOver16: 0,
          rafOver33: 0,
          submitsPerSec: 98.4,
          keySubmitP95: 11.8,
          k2p120P50: 16.5,
          k2p120P95: 27.5,
          k2p60P50: 35.0,
          k2p60P95: 44.0,
          cjkPassed: true,
        }),
      ]),
      causalAttribution: [
        "Background OSC spinner storms no longer trigger Web Tab panel reconciliation (2015.8/s -> 0.0/s).",
      ],
    };

    const md = renderWorkbench94ComparisonMarkdown(before, after);

    // Provenance & topology parity
    expect(md).toContain("`1d4f394c3`");
    expect(md).toContain("`c4ce8ef9b`");
    expect(md).toContain("44 mounted Tabs / 94 mounted Panes");
    expect(md).toContain("9 local Spaces");
    expect(md).not.toContain("Project");
    expect(md).toContain("key-to-pixel Driver");
    expect(md).toContain("IME preedit verified: `true`");
    expect(md).toContain("Post-Optimization Summary & Attribution");
    expect(md).toContain("2015.8/s -> 0.0/s");

    // Independently computed deltas:
    // agent-title-churn Renderer CPU mean: 133.5% -> 4.5% (-96.6%)
    expect(md).toContain("133.5%");
    expect(md).toContain("4.5%");
    expect(md).toContain("-96.6%");

    // idle Total Physical footprint: 1502 MiB -> 852 MiB (-650 MiB, -43.3%)
    expect(md).toContain("1502 MiB");
    expect(md).toContain("852 MiB");
    expect(md).toContain("-43.3%");

    // Host daemon -> local herdr-core Unix sockets: 186 -> 2 (-184, -98.9%)
    expect(md).toContain("186");
    expect(md).toContain("-98.9%");

    // Panel commits/s: 2015.8/s -> 0.0/s
    expect(md).toContain("2015.8/s");
    expect(md).toContain("0.0/s");

    // key-to-pixel 120Hz p95: 63.7 ms -> 25.7 ms (-59.7%) and 60Hz misses: 6 -> 0
    expect(md).toContain("63.7 ms");
    expect(md).toContain("25.7 ms");
    expect(md).toContain("-59.7%");
    expect(md).toContain("54 / 6 / 0");
    expect(md).toContain("60 / 0 / 0");
  });

  it("compares attach channels per mounted terminal when both reports carry them", () => {
    const base = makeWorkload({
      id: "idle",
      rendererCpuMean: 1,
      rendererCpuPeak: 1,
      gpuCpuMean: 0,
      hostDaemonCpuMean: 0,
      mainCpuMean: 0,
      totalCpuMean: 1,
      totalCpuPeak: 1,
      rendererFpMiB: 800,
      gpuFpMiB: 250,
      hostDaemonFpMiB: 120,
      totalFpMiB: 1270,
      sockets: 2,
      panelCommitsPerSec: 0,
      panelsCommitted: 0,
      longTasksOver50: 0,
      longTaskMaxMs: 0,
      rafOver16: 0,
      rafOver33: 0,
      submitsPerSec: 0,
      keySubmitP95: 10,
      k2p120P50: 20,
      k2p120P95: 30,
      k2p60P50: 35,
      k2p60P95: 45,
    });
    const before = makeReport("SIGO-531-baseline", "2f80b87", [
      {
        ...base,
        attach: {
          channels: 173,
          observe: 88,
          active: 85,
          terminals: 88,
          duplicated: 85,
          opened: 180,
          mountedTerminals: 88,
        },
      },
    ]);
    const after = makeReport("SIGO-531", "abc1234", [
      {
        ...base,
        attach: {
          channels: 88,
          observe: 3,
          active: 85,
          terminals: 88,
          duplicated: 0,
          opened: 95,
          mountedTerminals: 88,
        },
      },
    ]);
    const markdown = renderWorkbench94ComparisonMarkdown(before, after);
    expect(markdown).toContain(
      "| `idle` | 173 (88 / 85) -> 88 (3 / 85) | 85 -> 0 | 88 -> 88 | 1.97 -> 1.00 |",
    );
  });

  it("rejects mismatched window dimensions, mounted pane counts, or missing baseline workloads", () => {
    const idleWorkload = makeWorkload({
      id: "idle",
      rendererCpuMean: 6.6,
      rendererCpuPeak: 18.5,
      gpuCpuMean: 0.6,
      hostDaemonCpuMean: 0.2,
      mainCpuMean: 1.1,
      totalCpuMean: 8.6,
      totalCpuPeak: 20.3,
      rendererFpMiB: 935,
      gpuFpMiB: 351,
      hostDaemonFpMiB: 126,
      totalFpMiB: 1502,
      sockets: 186,
      panelCommitsPerSec: 0,
      panelsCommitted: 0,
      longTasksOver50: 0,
      longTaskMaxMs: 0,
      rafOver16: 2,
      rafOver33: 0,
      submitsPerSec: 0,
      keySubmitP95: 13.8,
      k2p120P50: 20.5,
      k2p120P95: 26.9,
      k2p60P50: 34.1,
      k2p60P95: 41.8,
    });
    const before = makeReport("SIGO-458", "1d4f394c3", [idleWorkload]);
    const wrongWindow: Workbench94Report = {
      ...before,
      ticket: "SIGO-463",
      env: { ...before.env, windowPt: { width: 1280, height: 800 } },
    };
    expect(() => renderWorkbench94ComparisonMarkdown(before, wrongWindow)).toThrow(/windowPt/);

    const wrongPanes: Workbench94Report = {
      ...before,
      ticket: "SIGO-463",
      topology: {
        ...before.topology,
        configured: { ...before.topology.configured, totalMountedPanes: 40 },
      },
    };
    expect(() => renderWorkbench94ComparisonMarkdown(before, wrongPanes)).toThrow(
      /totalMountedPanes/,
    );

    const missingWorkload: Workbench94Report = {
      ...before,
      ticket: "SIGO-463",
      workloads: [],
    };
    expect(() => renderWorkbench94ComparisonMarkdown(before, missingWorkload)).toThrow(
      /missing workload "idle"/i,
    );
  });
});

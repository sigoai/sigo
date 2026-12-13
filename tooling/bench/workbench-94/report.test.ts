import { describe, expect, it } from "vitest";

import {
  parseBenchCliOptions,
  renderWorkbench94MarkdownReport,
  resolveRefreshTargets,
  workbench94ReportSchema,
  type ConnectedDisplayInfo,
  type Workbench94Report,
} from "./report.ts";

const DUAL_DISPLAYS: readonly ConnectedDisplayInfo[] = [
  {
    name: "Built-in Retina Display",
    refreshHz: 120,
    scaleFactor: 2,
    x: 0,
    y: 0,
    width: 1728,
    height: 1117,
  },
  {
    name: "DELL U2421E (1)",
    refreshHz: 60,
    scaleFactor: 1,
    x: 0,
    y: -1200,
    width: 1920,
    height: 1200,
  },
];

const SINGLE_120_DISPLAY: readonly ConnectedDisplayInfo[] = [
  {
    name: "Built-in Retina Display",
    refreshHz: 120,
    scaleFactor: 2,
    x: 0,
    y: 0,
    width: 1728,
    height: 1117,
  },
];

describe("parseBenchCliOptions & resolveRefreshTargets", () => {
  it("distinguishes formal defaults from --smoke parameters and validates --window / --hz", () => {
    const formal = parseBenchCliOptions([]);
    expect(formal.mode).toBe("formal");
    expect(formal.ticket).toBe("SIGO-458");
    expect(formal.windowPt).toEqual({ width: 1440, height: 900 });
    expect(formal.steadyDurationMs).toBe(8_000);
    expect(formal.k2pSamples).toBe(40);
    expect(formal.hzSpec).toBe("auto");
    expect(formal.workloads).toEqual([
      "idle",
      "neighbor-10hz",
      "agent-title-churn",
      "neighbor-cjk-flood",
    ]);

    const afterRun = parseBenchCliOptions([
      "--ticket",
      "SIGO-463",
      "--compare-baseline",
      "docs/research/data/sigo-458-workbench-94-baseline.json",
      "--comparison-out",
      "docs/research/data/sigo-463-workbench-94-comparison.md",
    ]);
    expect(afterRun.ticket).toBe("SIGO-463");
    expect(afterRun.compareBaseline).toMatch(/sigo-458-workbench-94-baseline\.json$/);
    expect(afterRun.comparisonOut).toMatch(/sigo-463-workbench-94-comparison\.md$/);

    const smoke = parseBenchCliOptions(["--smoke", "--hz", "60"]);
    expect(smoke.mode).toBe("smoke");
    expect(smoke.steadyDurationMs).toBe(1_200);
    expect(smoke.k2pSamples).toBe(12);
    expect(smoke.hzSpec).toEqual([60]);

    expect(() => parseBenchCliOptions(["--window", "bad"])).toThrow(/--window/);
    expect(() => parseBenchCliOptions(["--workloads", "unknown"])).toThrow(/--workloads/);
    expect(() => parseBenchCliOptions(["--ticket", "   "])).toThrow(/--ticket/);
  });

  it("resolves dual-display 120Hz+60Hz targets automatically and supports explicit per-Hz specification on single-display hosts", () => {
    const dualPlan = resolveRefreshTargets(DUAL_DISPLAYS, "auto");
    expect(dualPlan.retinaDisplay.name).toBe("Built-in Retina Display");
    expect(
      dualPlan.k2pTargets.map((t) => ({ requestedHz: t.requestedHz, matched: t.matched })),
    ).toEqual([
      { requestedHz: 120, matched: true },
      { requestedHz: 60, matched: true },
    ]);

    const singleAuto = resolveRefreshTargets(SINGLE_120_DISPLAY, "auto");
    expect(singleAuto.k2pTargets).toHaveLength(1);
    expect(singleAuto.k2pTargets[0]?.requestedHz).toBe(120);
    expect(singleAuto.k2pTargets[0]?.matched).toBe(true);

    // Explicit --hz 60 on a single-display host places on the available display while recording requestedHz=60 vs actualDisplayHz=120.
    const singleExplicit60 = resolveRefreshTargets(SINGLE_120_DISPLAY, [60]);
    expect(singleExplicit60.k2pTargets).toHaveLength(1);
    expect(singleExplicit60.k2pTargets[0]?.requestedHz).toBe(60);
    expect(singleExplicit60.k2pTargets[0]?.display.refreshHz).toBe(120);
    expect(singleExplicit60.k2pTargets[0]?.matched).toBe(false);
  });
});

describe("workbench94ReportSchema & renderWorkbench94MarkdownReport", () => {
  it("validates structured JSON output and formats summary tables for all 4 workloads", () => {
    const makeProc = (pid: number, cpuMean: number, cpuPeak: number, fpMiB: number) => ({
      pid,
      cpu: { n: 10, mean: cpuMean, peak: cpuPeak, min: cpuMean },
      rssMeanMiB: fpMiB,
      rssPeakMiB: fpMiB + 10,
      physicalFootprintBytes: fpMiB * 1024 * 1024,
      physicalFootprintPeakBytes: (fpMiB + 10) * 1024 * 1024,
      physicalFootprintMiB: fpMiB,
      physicalFootprintPeakMiB: fpMiB + 10,
    });

    const report: Workbench94Report = {
      schemaVersion: 1,
      ticket: "SIGO-458",
      mode: "formal",
      measuredAt: "2026-12-08T06:00:00.000Z",
      env: {
        machine: "Mac14,6",
        chip: "Apple M2 Max",
        os: "macOS 15.2 (24C101)",
        hcVersion: "hc 0.1.23",
        electronVersion: "45.4.1",
        sigoCommit: "abc12345",
        windowPt: { width: 1440, height: 900 },
        retinaDisplay: {
          name: "Built-in Retina Display",
          refreshHz: 120,
          scaleFactor: 2,
        },
        connectedDisplays: [...DUAL_DISPLAYS],
      },
      topology: {
        configured: {
          localSpaces: 9,
          localTabs: 40,
          localMountedPanes: 90,
          localMountedLivePanes: 84,
          localMountedFinishedPanes: 6,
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
          mountedPaneCards: 94,
          mountedSurfaceCanvases: 88,
          mountedExitBars: 6,
          windowInnerPt: { width: 1440, height: 872 },
          devicePixelRatio: 2,
        },
      },
      workloads: [
        {
          id: "agent-title-churn",
          steadyDurationMs: 8_000,
          effectiveRates: {
            durationSec: 8,
            neighborFramesDelta: 0,
            neighborBytesDelta: 0,
            neighborFramesPerSec: 0,
            neighborBytesPerSec: 0,
            neighborMiBPerSec: 0,
            agentTitleEventsDelta: 400,
            agentTitleEventsPerSec: 50,
          },
          processes: {
            sampleCount: 32,
            main: makeProc(1001, 5.2, 8.1, 95),
            renderer: makeProc(1003, 146.4, 168.9, 610),
            gpu: makeProc(1002, 11.3, 16.0, 520),
            companion: makeProc(1005, 19.8, 26.4, 148),
            totalClient: {
              cpu: { n: 32, mean: 182.7, peak: 210.2, min: 160.0 },
              rssMeanMiB: 1373,
              rssPeakMiB: 1413,
              physicalFootprintBytes: 1373 * 1024 * 1024,
              physicalFootprintPeakBytes: 1413 * 1024 * 1024,
              physicalFootprintMiB: 1373,
              physicalFootprintPeakMiB: 1413,
            },
          },
          unixSockets: {
            companionToCoreSockets: 185,
            companionTotalUnixSockets: 188,
            coreBoundOrAcceptedSockets: 186,
          },
          panelCommits: {
            totalCommitsDelta: 17_600,
            commitsPerSec: 2_200,
            distinctPanelsCommitted: 44,
            maxSinglePanelCommitsDelta: 400,
          },
          stage: {
            durationMs: 8_000,
            submitCount: 400,
            submitsPerSec: 50,
            submitCallCpuMs: {
              n: 400,
              min: 0.2,
              max: 2.1,
              mean: 0.6,
              p50: 0.5,
              p95: 1.4,
              p99: 1.9,
            },
            gpuWorkMs: {
              n: 400,
              min: 0.8,
              max: 4.5,
              mean: 1.6,
              p50: 1.5,
              p95: 3.2,
              p99: 4.1,
            },
            longTasks: {
              count: 48,
              over50MsCount: 48,
              totalMs: 3_420,
              maxMs: 96.4,
              p95Ms: 88.1,
            },
            raf: {
              summaryMs: {
                n: 300,
                min: 8.1,
                max: 98.2,
                mean: 26.6,
                p50: 18.4,
                p95: 74.0,
                p99: 92.1,
              },
              longFramesOver16: 180,
              longFramesOver33: 64,
            },
          },
          keyStages: {
            samplesAttempted: 40,
            samplesHit: 40,
            keydownToGpuSubmitMs: {
              n: 40,
              min: 4.2,
              max: 94.0,
              mean: 28.5,
              p50: 21.0,
              p95: 79.4,
              p99: 94.0,
            },
            keydownToGpuDoneMs: {
              n: 40,
              min: 5.8,
              max: 96.1,
              mean: 30.2,
              p50: 22.8,
              p95: 81.2,
              p99: 96.1,
            },
            keydownToNextRafMs: {
              n: 40,
              min: 8.4,
              max: 99.0,
              mean: 33.4,
              p50: 25.5,
              p95: 85.0,
              p99: 99.0,
            },
          },
          keyToPixel: [
            {
              driver: "window",
              requestedHz: 120,
              actualDisplayHz: 120,
              display: "Built-in Retina Display",
              matchedPhysicalDisplay: true,
              hits: 80,
              misses: 0,
              unstable: 0,
              p50Ms: 38.4,
              p95Ms: 89.2,
              p99Ms: 104.5,
              meanMs: 46.1,
              minMs: 22.0,
              maxMs: 108.0,
            },
            {
              requestedHz: 60,
              actualDisplayHz: 60,
              display: "DELL U2421E (1)",
              matchedPhysicalDisplay: true,
              hits: 80,
              misses: 0,
              unstable: 0,
              p50Ms: 58.1,
              p95Ms: 112.6,
              p99Ms: 128.0,
              meanMs: 67.4,
              minMs: 39.2,
              maxMs: 131.4,
            },
          ],
          foregroundCjkCheck: null,
        },
      ],
      causalAttribution: [
        "5x10 Hz background OSC 0 spinner frames (50/s) bypass Host daemon title normalization and trigger 44-Tab React cascades (2,200 panel commits/s).",
      ],
    };

    const parsed = workbench94ReportSchema.safeParse(report);
    expect(parsed.success).toBe(true);

    const markdown = renderWorkbench94MarkdownReport(report);
    expect(markdown).toContain("1440x900 pt (2x Retina)");
    expect(markdown).toContain("44 mounted Tabs / 94 mounted Panes");
    expect(markdown).toContain("88 surface canvases + 6 finished exit bars");
    expect(markdown).toContain("9 Spaces");
    expect(markdown).not.toContain("Project");
    expect(markdown).toContain("`window` (CDP key)");
    expect(markdown).toContain("agent-title-churn");
    expect(markdown).toContain("146.4%");
    expect(markdown).toContain("185");
    expect(markdown).toContain("38.4 ms");
    expect(markdown).toContain("89.2 ms");
    expect(markdown).toContain("112.6 ms");
    expect(markdown).toContain("2200.0/s");
  });
});

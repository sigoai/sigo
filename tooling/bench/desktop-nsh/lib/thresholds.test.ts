import { describe, expect, it } from "vitest";

import {
  evaluateGate1,
  evaluateGate2Startup,
  evaluateGate2Throughput,
  evaluateGate5,
  evaluateGate7,
  evaluateGate8,
  evaluateGate9,
  evaluateSuiteVerdict,
} from "./thresholds.ts";
import type { Gate1TargetRun, QuietMetadata } from "./types.ts";

const QUIET_OK: QuietMetadata = {
  loadBefore: 2.5,
  loadDuringMean: 2.8,
  loadDuringMax: 3.4,
  loadAfter: 2.6,
  sampleCount: 15,
  externalCpuMean: 60,
  externalCpuMax: 110,
  ownCpuMean: 45,
  ownCpuMax: 70,
  ruleMode: "strict",
  valid: true,
  violations: [],
};

const QUIET_NOISY: QuietMetadata = {
  ...QUIET_OK,
  loadBefore: 5.2,
  valid: false,
  violations: ["load_before 5.20 exceeded threshold 4.00"],
};

describe("ADR-0087 gate threshold evaluators", () => {
  it("evaluates Gate 1 against Ghostty at 120 Hz and 60 Hz", () => {
    const makeRun = (
      target: Gate1TargetRun["target"],
      refreshHz: number,
      p50Ms: number,
    ): Gate1TargetRun => ({
      target,
      refreshHz,
      samplesRequested: 120,
      dp088Mode: false,
      latency: {
        n: 120,
        misses: 0,
        unstable: 0,
        minMs: 8,
        meanMs: p50Ms,
        p50Ms,
        p95Ms: p50Ms + 8,
        p99Ms: p50Ms + 14,
        maxMs: p50Ms + 20,
      },
      quiet: QUIET_OK,
      rawFile: "g1.json",
    });

    expect(
      evaluateGate1(
        [
          makeRun("nsh-immediate", 120, 13.6),
          makeRun("ghostty", 120, 31.1),
          makeRun("nsh-immediate", 60, 28.1),
          makeRun("ghostty", 60, 41.7),
        ],
        QUIET_OK,
      ).verdict,
    ).toBe("pass");

    const slower = evaluateGate1(
      [makeRun("nsh-immediate", 60, 44.2), makeRun("ghostty", 60, 41.7)],
      QUIET_OK,
    );
    expect(slower.verdict).toBe("fail");
    expect(slower.reasons[0]).toMatch(/exceeded Ghostty/);

    expect(
      evaluateGate1(
        [makeRun("nsh-immediate", 120, 13.6), makeRun("ghostty", 120, 31.1)],
        QUIET_NOISY,
      ).verdict,
    ).toBe("fail");
  });

  it("evaluates Gate 2 startup and throughput thresholds", () => {
    expect(
      evaluateGate2Startup({
        coldMedianPromptMs: 1200,
        warmMedianPromptMs: 650,
        trials: [
          {
            kind: "cold",
            trialIndex: 0,
            processSpawnToHealthMs: 300,
            processSpawnToConnectedMs: 600,
            processSpawnToFirstRenderMs: 900,
            processSpawnToPromptTextMs: 700,
            processSpawnToPromptMs: 1200,
          },
        ],
        quiet: QUIET_OK,
      }).verdict,
    ).toBe("pass");

    expect(
      evaluateGate2Throughput(
        [
          {
            scenario: "p12-cjk",
            panes: 12,
            workload: "cjk",
            durationMs: 10_000,
            frameP50Ms: 1.1,
            frameP95Ms: 5.9,
            frameMaxMs: 7.5,
            mainThreadCpuMeanPct: 4.2,
            mainThreadCpuMaxPct: 6.8,
            idleFpsAfterStop: 0,
            totalOutputBytes: 50_000_000,
            totalFramesRendered: 300,
            quiet: QUIET_OK,
          },
        ],
        QUIET_OK,
      ).verdict,
    ).toBe("pass");

    const overBudget = evaluateGate2Throughput(
      [
        {
          scenario: "p12-cjk",
          panes: 12,
          workload: "cjk",
          durationMs: 10_000,
          frameP50Ms: 5.0,
          frameP95Ms: 9.73,
          frameMaxMs: 21.0,
          mainThreadCpuMeanPct: 35.0,
          mainThreadCpuMaxPct: 42.0,
          idleFpsAfterStop: 4.0,
          totalOutputBytes: 10_000,
          totalFramesRendered: 100,
          quiet: QUIET_OK,
        },
      ],
      QUIET_OK,
    );
    expect(overBudget.verdict).toBe("fail");
    expect(overBudget.reasons).toHaveLength(3);
  });

  it("evaluates Gate 5 memory vs Electron baseline", () => {
    const scene = (
      medianFootprintMiB: number,
      sceneName: "idle12" | "idle12-web" = "idle12",
      webkitHelperFootprintMiB = 0,
    ) => ({
      scene: sceneName,
      medianFootprintMiB,
      medianRssMiB: medianFootprintMiB + 20,
      footprintSamplesMiB: [medianFootprintMiB],
      rssSamplesMiB: [medianFootprintMiB + 20],
      webkitHelperFootprintMiB,
      daemonFootprintMiB: 15,
      coreFootprintMiB: 25,
      processes: [],
      quiet: QUIET_OK,
    });
    expect(
      evaluateGate5({ nsh: [scene(180)], electronBaseline: [scene(475)], quiet: QUIET_OK }).verdict,
    ).toBe("pass");
    expect(
      evaluateGate5({
        nsh: [scene(260, "idle12-web", 85)],
        electronBaseline: [scene(475)],
        quiet: QUIET_OK,
      }).verdict,
    ).toBe("pass");
    expect(
      evaluateGate5({
        nsh: [scene(510, "idle12-web", 120)],
        electronBaseline: [scene(475)],
        quiet: QUIET_OK,
      }).verdict,
    ).toBe("fail");
    expect(
      evaluateGate5({ nsh: [scene(510)], electronBaseline: [scene(475)], quiet: QUIET_OK }).verdict,
    ).toBe("fail");
  });

  it("evaluates Gate 7 htop latency and mixed backend-saturation isolation", () => {
    const htopPass = {
      workload: "htop" as const,
      floodPanes: 11,
      latency: {
        n: 120,
        misses: 0,
        unstable: 0,
        minMs: 9,
        meanMs: 17,
        p50Ms: 16.05,
        p95Ms: 28.8,
        p99Ms: 40.5,
        maxMs: 45,
      },
      clientKeyToPresentP50Ms: 0.1,
      clientRenderP95Ms: 4.9,
      floodOutputBytes: 270_000_000,
      floodPaneFpsMean: 28.6,
      backendCpuIsolated: false,
      quiet: QUIET_OK,
      rawFile: "g7-htop.json",
    };
    const mixedIsolated = {
      workload: "mixed" as const,
      floodPanes: 11,
      latency: {
        n: 120,
        misses: 0,
        unstable: 0,
        minMs: 120,
        meanMs: 340,
        p50Ms: 346.5,
        p95Ms: 422,
        p99Ms: 475,
        maxMs: 490,
      },
      clientKeyToPresentP50Ms: 8.16,
      clientRenderP95Ms: 0.99,
      floodOutputBytes: 2_766_000_000,
      floodPaneFpsMean: 30.0,
      backendCpuIsolated: true,
      quiet: QUIET_OK,
      rawFile: "g7-mixed.json",
    };
    expect(evaluateGate7([htopPass, mixedIsolated], 29.8, QUIET_OK).verdict).toBe("pass");
    expect(
      evaluateGate7([htopPass, { ...mixedIsolated, backendCpuIsolated: false }], 29.8, QUIET_OK)
        .verdict,
    ).toBe("fail");
  });

  it("evaluates Gate 8 resize/divider/tear/scroll and Gate 9 shell stall + steady CPU", () => {
    const g8Pass = evaluateGate8({
      windowResize: {
        framesTotal: 177,
        sizeChanges: 80,
        dividerFramesDetected: 0,
        dividerSpanPx: 0,
        blankFrames: 0,
        staleFrames: 0,
        presentP50Ms: 1.2,
        presentP95Ms: 4.1,
        liveResizePresentCount: 184,
        pass: true,
        quiet: QUIET_OK,
      },
      dividerDrag: {
        framesTotal: 75,
        sizeChanges: 0,
        dividerFramesDetected: 75,
        dividerSpanPx: 566,
        blankFrames: 0,
        staleFrames: 0,
        presentP50Ms: 1.4,
        presentP95Ms: 4.5,
        liveResizePresentCount: 440,
        pass: true,
        quiet: QUIET_OK,
      },
      tearing: [
        {
          label: "windowed-immediate",
          presentMode: "immediate",
          fullscreen: false,
          framesTotal: 90,
          validBarFrames: 86,
          tornFrames: 0,
          pass: true,
          quiet: QUIET_OK,
        },
      ],
      inertialScroll: {
        framesRendered: 317,
        presentP50Ms: 0.7,
        presentP95Ms: 1.85,
        idleFpsAfterSettle: 0,
        pass: true,
        quiet: QUIET_OK,
      },
      quiet: QUIET_OK,
    });
    expect(g8Pass.verdict).toBe("pass");

    const g9Pass = evaluateGate9({
      shellStall: {
        dividerDragFrameGapP95Ms: 9.2,
        dividerDragFrameGapMaxMs: 12.1,
        stallsOverOneFrame: 0,
        quiet: QUIET_OK,
      },
      nshSteady: {
        runtime: "nsh",
        durationSec: 30,
        appCpuTimeDeltaSec: 3.2,
        appCpuPercentMean: 10.7,
        appCpuPercentPeak: 18.2,
        daemonCpuTimeDeltaSec: 1.1,
        coreCpuTimeDeltaSec: 1.8,
        processCount: 1,
        quiet: QUIET_OK,
      },
      electronSteady: {
        runtime: "electron",
        durationSec: 30,
        appCpuTimeDeltaSec: 11.4,
        appCpuPercentMean: 38.0,
        appCpuPercentPeak: 54.0,
        daemonCpuTimeDeltaSec: 1.2,
        coreCpuTimeDeltaSec: 1.9,
        processCount: 4,
        quiet: QUIET_OK,
      },
      quiet: QUIET_OK,
    });
    expect(g9Pass.verdict).toBe("pass");

    const switched = (p95Ms: number, missed: number) =>
      evaluateGate9({
        switchCheck: {
          switches: [
            { name: "tab", clicks: 20, missed, p50Ms: 12, p95Ms, maxMs: 90, firstMs: [30, 31] },
          ],
          quiet: QUIET_OK,
        },
        quiet: QUIET_OK,
      }).reasons.filter((reason) => reason.includes("tab click"));
    expect(switched(15, 0)).toEqual([]);
    expect(switched(80, 0)).toHaveLength(1);
    expect(switched(15, 2)).toHaveLength(1);

    const g9Fail = evaluateGate9({
      nshSteady: {
        runtime: "nsh",
        durationSec: 30,
        appCpuTimeDeltaSec: 12.0,
        appCpuPercentMean: 40.0,
        appCpuPercentPeak: 55.0,
        daemonCpuTimeDeltaSec: 1.0,
        coreCpuTimeDeltaSec: 1.5,
        processCount: 1,
        quiet: QUIET_OK,
      },
      electronSteady: {
        runtime: "electron",
        durationSec: 30,
        appCpuTimeDeltaSec: 11.4,
        appCpuPercentMean: 38.0,
        appCpuPercentPeak: 54.0,
        daemonCpuTimeDeltaSec: 1.2,
        coreCpuTimeDeltaSec: 1.9,
        processCount: 4,
        quiet: QUIET_OK,
      },
      quiet: QUIET_OK,
    });
    expect(g9Fail.verdict).toBe("fail");

    expect(evaluateSuiteVerdict([])).toBe("skipped");
  });
});

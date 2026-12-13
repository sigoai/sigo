// Runs one workload iteration of the 94-pane benchmark: steady-state resources, key stages, CJK, and key-to-pixel.
import { join } from "node:path";

import type { ElectronApplication, Page } from "@playwright/test";

import type { AttachProxy } from "../attach-proxy.ts";
import type { IsolatedWorkbench94 } from "../isolated-workbench.ts";
import { summarizePanelCommits, summarizeStageWindow, type DesktopProcessMap } from "../metrics.ts";
import { sampleHostDaemonUnixSockets, startDesktopResourceMonitor } from "../os-sampler.ts";
import {
  focusEchoPaneInput,
  measureEchoPaneKeyToPixel,
  measureForegroundKeyStages,
  measureRafIntervals,
  placeWindowOnDisplay,
  readStageProbeAndPanelCommits,
  resetInPageStageProbe,
  verifyForegroundCjkInteractive,
} from "../page-probe.ts";
import type { K2pTierResult, RefreshPlan, RefreshTarget, WorkloadMeasurement } from "../report.ts";
import { computeEffectiveWorkloadRates, type Workbench94WorkloadId } from "../workloads.ts";
import { mountedTerminalCount } from "./setup.ts";

export interface WorkloadOptions {
  readonly steadyDurationMs: number;
  readonly cpuSampleIntervalMs: number;
  readonly keyStageSamples: number;
  readonly k2pSamples: number;
  readonly k2pWarmup: number;
  readonly k2pDriver: "window" | "hid";
  readonly skipK2p: boolean;
  readonly selectInputSource: string;
  readonly windowPt: { readonly width: number; readonly height: number };
  readonly outDir: string;
}

export interface WorkloadRunParams {
  readonly page: Page;
  readonly app: ElectronApplication;
  readonly workloadId: Workbench94WorkloadId;
  readonly echoPaneId: string;
  readonly echoTerminal: string;
  readonly workbench: IsolatedWorkbench94;
  readonly options: WorkloadOptions;
  readonly refreshPlan: RefreshPlan;
  readonly k2pTargetsForRun: readonly RefreshTarget[];
  readonly processMap: DesktopProcessMap;
  readonly proxy: AttachProxy;
  readonly sigoCommit: string;
  readonly repoDir: string;
}

export async function runWorkload(params: WorkloadRunParams): Promise<WorkloadMeasurement> {
  const { page, app, workloadId, echoPaneId, echoTerminal, workbench: wb, options } = params;
  console.error(`[workbench-94] Running workload "${workloadId}"...`);
  await placeWindowOnDisplay(app, params.refreshPlan.retinaDisplay, options.windowPt);
  await focusEchoPaneInput(page, echoPaneId);

  wb.setWorkloadMode(workloadId);
  await page.waitForTimeout(450);

  // Phase A: Steady-state CPU, Physical footprint, Unix sockets, panel commits, and longtask sampling.
  // The rAF probe runs in its own window after the CPU window: a rAF loop keeps the renderer and GPU producing frames,
  // so sampling CPU during it measured the probe itself (+0.7..+3 pp; SIGO-524 follow-up B1).
  await resetInPageStageProbe(page);
  const beforeProbe = await readStageProbeAndPanelCommits(page);
  const countersBefore = wb.readWorkloadCounters();
  const startedAt = Date.now();
  const resourceMonitor = startDesktopResourceMonitor(
    params.processMap,
    options.cpuSampleIntervalMs,
  );

  await page.waitForTimeout(options.steadyDurationMs);
  const countersAfter = wb.readWorkloadCounters();
  const afterProbe = await readStageProbeAndPanelCommits(page);
  const elapsedMs = Math.max(1, Date.now() - startedAt);
  const processes = await resourceMonitor.stop();
  const rafIntervals = await measureRafIntervals(page, options.steadyDurationMs);
  // Host daemon connects to the counting proxy, which holds the matching connections to the core one-to-one.
  const unixSockets = await sampleHostDaemonUnixSockets({
    hostDaemonPid: params.processMap.hostDaemonPid,
    hostCorePid: params.proxy.pid,
    hostSocketPath: params.proxy.socketPath,
  });
  const attach = {
    ...params.proxy.snapshot(),
    mountedTerminals: await mountedTerminalCount(page),
  };

  const effectiveRates = computeEffectiveWorkloadRates({
    elapsedMs,
    neighborFramesDelta: Math.max(
      0,
      countersAfter.neighbor.frames - countersBefore.neighbor.frames,
    ),
    neighborBytesDelta: Math.max(0, countersAfter.neighbor.bytes - countersBefore.neighbor.bytes),
    agentTitleEventsDelta: Math.max(
      0,
      countersAfter.totalAgentTitleEvents - countersBefore.totalAgentTitleEvents,
    ),
  });

  const panelCommits = summarizePanelCommits(
    beforeProbe.panelCommits,
    afterProbe.panelCommits,
    elapsedMs,
  );
  const stage = summarizeStageWindow({
    elapsedMs,
    submits: afterProbe.submits,
    longTasks: afterProbe.longTasks,
    rafIntervals,
  });

  // Phase B: Foreground key-stage timing and (on neighbor-cjk-flood) mixed CJK + ASCII delivery & rendering check.
  const keyStages = await measureForegroundKeyStages(page, echoPaneId, options.keyStageSamples);

  let foregroundCjkCheck = null;
  if (workloadId === "neighbor-cjk-flood") {
    foregroundCjkCheck = await verifyForegroundCjkInteractive(page, echoPaneId, () =>
      wb.readTerminalScreen(echoTerminal),
    );
    if (!foregroundCjkCheck.passed) {
      throw new Error(
        `Foreground CJK verification failed during neighbor-cjk-flood: ${JSON.stringify(foregroundCjkCheck)}`,
      );
    }
  }

  // Phase C: ScreenCaptureKit `key-to-pixel` latency under active workload across target refresh rates.
  const keyToPixel: K2pTierResult[] = [];
  if (!options.skipK2p) {
    for (const target of params.k2pTargetsForRun) {
      const k2pOut = join(
        options.outDir,
        "key-to-pixel",
        `${workloadId}-${target.requestedHz}hz.json`,
      );
      const k2pResult = await measureEchoPaneKeyToPixel({
        app,
        page,
        mainPid: params.processMap.mainPid,
        echoPaneId,
        target,
        windowPt: options.windowPt,
        samples: options.k2pSamples,
        warmup: options.k2pWarmup,
        driver: options.k2pDriver,
        selectInputSource: options.selectInputSource,
        outputJsonPath: k2pOut,
        repoDir: params.repoDir,
        sigoCommit: params.sigoCommit,
        workloadId,
      });
      keyToPixel.push(k2pResult);
    }
    await placeWindowOnDisplay(app, params.refreshPlan.retinaDisplay, options.windowPt, {
      stealFocus: options.k2pDriver === "hid",
    });
  }

  wb.setWorkloadMode("idle");
  await page.waitForTimeout(250);

  return {
    id: workloadId,
    steadyDurationMs: elapsedMs,
    effectiveRates,
    processes,
    unixSockets,
    attach,
    panelCommits,
    stage,
    keyStages,
    keyToPixel,
    foregroundCjkCheck,
  };
}

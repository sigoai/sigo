// Production-scale 94-pane desktop benchmark CLI runner (SIGO-458).
// Launches two isolated `herdr-core` servers (local `default` + loopback `bench-remote` Machine target),
// seeds 9 local Spaces / 40 Tabs / 90 local panes (84 live + 6 finished; 150 total local terminals) + 1 remote Space / 4 Tabs / 4 panes
// = 44 mounted Tabs and 94 mounted panes inside an isolated Electron userData profile (`1440x900` pt 2x Retina),
// runs the 4 standard workloads, and writes structured JSON + Markdown reports.
//
// Quick smoke check:
//   node tooling/bench/workbench-94/run-bench.ts --smoke --skip-k2p
//   node tooling/bench/workbench-94/run-bench.ts --smoke
// Formal baseline / verification sampling:
//   node tooling/bench/workbench-94/run-bench.ts --out .scratch/workbench-94/baseline
import { execFileSync } from "node:child_process";
import { existsSync } from "node:fs";
import { mkdir, readFile, writeFile } from "node:fs/promises";
import { dirname, join, resolve } from "node:path";

import type { ElectronApplication, Page } from "@playwright/test";

import { launchDesktop } from "../../tests/desktop-fixture.ts";
import { startAttachProxy, type AttachProxy } from "./attach-proxy.ts";
import { renderWorkbench94ComparisonMarkdown } from "./compare.ts";
import { startIsolatedWorkbench94, type IsolatedWorkbench94 } from "./isolated-workbench.ts";
import {
  resolveDesktopProcessMap,
  summarizePanelCommits,
  summarizeStageWindow,
} from "./metrics.ts";
import {
  detectConnectedDisplays,
  detectHostMetadata,
  sampleHostDaemonUnixSockets,
  startDesktopResourceMonitor,
} from "./os-sampler.ts";
import {
  enableFocusEmulation,
  focusEchoPaneInput,
  installWorkbenchStageProbe,
  measureEchoPaneKeyToPixel,
  measureForegroundKeyStages,
  measureRafIntervals,
  placeWindowOnDisplay,
  proveEchoPtyPath,
  readRuntimeTopology,
  readStageProbeAndPanelCommits,
  readVerifiedDomTopology,
  resetInPageStageProbe,
  verifyForegroundCjkInteractive,
} from "./page-probe.ts";
import {
  parseBenchCliOptions,
  renderWorkbench94MarkdownReport,
  resolveRefreshTargets,
  workbench94ReportSchema,
  type K2pTierResult,
  type Workbench94Report,
  type WorkloadMeasurement,
} from "./report.ts";
import { computeEffectiveWorkloadRates } from "./workloads.ts";

const HERE = import.meta.dirname;
const REPO_DIR = resolve(HERE, "../../..");
const K2P_CLI = resolve(HERE, "../key-to-pixel/cli.ts");

function verifyBuiltArtifacts(): void {
  const required = [
    "apps/desktop/dist/main.js",
    "apps/host-daemon/dist/main.js",
    "apps/web/dist/index.html",
  ];
  const missing = required.filter((rel) => !existsSync(join(REPO_DIR, rel)));
  if (missing.length > 0) {
    throw new Error(
      `Missing built artifacts (${missing.join(", ")}). Run \`pnpm build:test\` in this checkout first.`,
    );
  }
  // Ensure Electron's first-run binary extraction completes before `launchDesktop` captures stdout of `require("electron")`.
  if (!process.env.SIGO_TEST_DESKTOP_EXECUTABLE) {
    execFileSync(process.execPath, ["-e", 'require("electron")'], {
      cwd: join(REPO_DIR, "apps/desktop"),
      stdio: ["ignore", "ignore", "inherit"],
    });
  }
}

function verifyKeyToPixelPermissions(): void {
  execFileSync(process.execPath, [K2P_CLI, "preflight"], {
    cwd: REPO_DIR,
    stdio: ["ignore", "pipe", "inherit"],
  });
}

/**
 * Wait until every pane is mounted: before ADR-0049 every Tab keeps its DOM (count Tabs, cards, canvases, exit bars); with the
 * workbench runtime (SIGO-530) only the shown Tab has DOM and every live terminal is mounted in the runtime instead.
 */
async function waitForMountedTopology(
  page: Page,
  expected: {
    readonly tabs: number;
    readonly panes: number;
    readonly liveCanvases: number;
    readonly exitBars: number;
  },
  timeoutMs = 45_000,
): Promise<Awaited<ReturnType<typeof readVerifiedDomTopology>>> {
  const deadline = Date.now() + timeoutMs;
  const read = async () => ({
    ...(await readVerifiedDomTopology(page)),
    ...(await readRuntimeTopology(page)),
  });
  let last = await read();
  while (
    last.runtimeMounted === null
      ? last.mountedTabPanels !== expected.tabs ||
        last.mountedPaneCards !== expected.panes ||
        last.mountedSurfaceCanvases !== expected.liveCanvases ||
        last.mountedExitBars !== expected.exitBars
      : last.runtimeMounted !== expected.liveCanvases
  ) {
    if (Date.now() >= deadline) {
      throw new Error(
        `Timed out waiting for ${expected.tabs} Tabs / ${expected.panes} panes (${expected.liveCanvases} canvases + ${expected.exitBars} exit bars); observed ${last.mountedTabPanels} Tabs / ${last.mountedPaneCards} panes (${last.mountedSurfaceCanvases} canvases + ${last.mountedExitBars} exit bars), runtime mounted ${last.runtimeMounted ?? "n/a"}.`,
      );
    }
    await new Promise((r) => setTimeout(r, 150));
    last = await read();
  }
  return last;
}

/** Terminals mounted right now: runtime-mounted (ADR-0049) or, before the runtime, live surface canvases in the DOM. */
async function mountedTerminalCount(page: Page): Promise<number> {
  const { runtimeMounted } = await readRuntimeTopology(page);
  if (runtimeMounted !== null) return runtimeMounted;
  return (await readVerifiedDomTopology(page)).mountedSurfaceCanvases;
}

/** Background Presize settles in about 10 s for ~90 terminals (SIGO-530 notes): wait until no new address is presized for 3 s. */
async function waitForPresizeSettled(page: Page, timeoutMs = 60_000): Promise<number> {
  const deadline = Date.now() + timeoutMs;
  let last = (await readRuntimeTopology(page)).presized;
  let stableSince = Date.now();
  while (Date.now() - stableSince < 3_000 && Date.now() < deadline) {
    await new Promise((r) => setTimeout(r, 250));
    const now = (await readRuntimeTopology(page)).presized;
    if (now !== last) {
      last = now;
      stableSince = Date.now();
    }
  }
  return last;
}

async function main(): Promise<void> {
  const options = parseBenchCliOptions(process.argv.slice(2));
  verifyBuiltArtifacts();
  if (!options.skipK2p) {
    verifyKeyToPixelPermissions();
  }

  const displays = detectConnectedDisplays();
  const refreshPlan = resolveRefreshTargets(displays, options.hzSpec);
  const k2pTargetsForRun =
    options.mode === "smoke" && options.hzSpec === "auto"
      ? refreshPlan.k2pTargets.slice(0, 1)
      : refreshPlan.k2pTargets;

  let isolated: IsolatedWorkbench94 | undefined;
  let desktopApp: ElectronApplication | undefined;
  let attachProxy: AttachProxy | undefined;
  let releaseFocusEmulation: (() => Promise<void>) | undefined;
  let cleaningUp = false;

  const cleanupAll = async () => {
    if (cleaningUp) return;
    cleaningUp = true;
    const detachFocus = releaseFocusEmulation;
    releaseFocusEmulation = undefined;
    const appToClose = desktopApp;
    desktopApp = undefined;
    const wbToDispose = isolated;
    isolated = undefined;
    const proxyToStop = attachProxy;
    attachProxy = undefined;

    await detachFocus?.().catch(() => {
      // Ignore if CDP session already closed.
    });
    await appToClose?.close().catch(() => {
      // Ignore if Electron already exited.
    });
    await proxyToStop?.stop().catch(() => {
      // Ignore if the proxy already exited.
    });
    await wbToDispose?.dispose().catch(() => {
      // Ignore secondary cleanup failure after primary teardown attempt.
    });
  };

  const onSignal = (sig: NodeJS.Signals) => {
    console.error(`Received ${sig}; cleaning up isolated desktop and herdr-core processes...`);
    void cleanupAll().finally(() => {
      process.exit(130);
    });
  };
  process.once("SIGINT", onSignal);
  process.once("SIGTERM", onSignal);

  try {
    console.error(
      `[workbench-94] Starting isolated local + loopback Machine target cores (${options.mode} mode)...`,
    );
    isolated = await startIsolatedWorkbench94();
    const wb = isolated;
    const hostMeta = detectHostMetadata(REPO_DIR, wb.host.hc);

    // Host daemon reaches the host core through a counting proxy so steady-state attach channels can be compared with mounted
    // terminals (SIGO-531). The proxy forwards bytes unchanged in its own process.
    attachProxy = await startAttachProxy({
      socketPath: join(wb.host.root, "attach.sock"),
      coreSocket: wb.host.socketPath,
      snapshotPath: join(wb.root, "attach.json"),
    });
    const proxy = attachProxy;

    console.error("[workbench-94] Launching isolated Electron desktop workbench...");
    desktopApp = await launchDesktop(wb.host.root, undefined, {
      env: { HC_SOCKET: proxy.socketPath },
    });
    const app = desktopApp;
    const page = await app.firstWindow({ timeout: 25_000 });

    await installWorkbenchStageProbe(page);
    await page.reload();
    releaseFocusEmulation = await enableFocusEmulation(page);

    await placeWindowOnDisplay(app, refreshPlan.retinaDisplay, options.windowPt, {
      stealFocus: options.k2pDriver === "hid",
    });

    const summary = wb.topology.summary;
    const verifiedDom = await waitForMountedTopology(page, {
      tabs: summary.totalMountedTabs,
      panes: summary.totalMountedPanes,
      liveCanvases: summary.localMountedLivePanes + summary.remoteMountedPanes,
      exitBars: summary.localMountedFinishedPanes,
    });
    if (!verifiedDom.hasScreenHook || !verifiedDom.hasPanelCommitHook) {
      throw new Error(
        "Test hooks (`window.sigoTerminalScreen` / `window.sigoPanelCommits`) are missing. Rebuild with `pnpm build:test`.",
      );
    }

    // Briefly visit the loopback Machine target Space so both WebSurface GPU layers initialize their swapchains and glyph atlases,
    // then return to foreground Space 1 / Tab 1 and allow PresizePlanner to settle.
    await page.locator(`[data-space-id="${wb.topology.remoteSpaceId}"]`).first().click();
    await page.waitForTimeout(400);
    await page.locator(`[data-space-id="${wb.topology.foreground.spaceId}"]`).first().click();
    await page.waitForTimeout(options.settleMs);
    const presized = await waitForPresizeSettled(page);
    console.error(`[workbench-94] Background Presize settled (${presized} terminals).`);

    const rawMetrics = await app.evaluate(({ app: electronApp }) =>
      electronApp.getAppMetrics().map((m) => {
        const item: { pid: number; type: string; serviceName?: string; name?: string } = {
          pid: m.pid,
          type: m.type,
        };
        if (m.serviceName !== undefined) item.serviceName = m.serviceName;
        if (m.name !== undefined) item.name = m.name;
        return item;
      }),
    );
    const processMap = resolveDesktopProcessMap(rawMetrics);
    const electronVersion = await app.evaluate(() => process.versions.electron);

    const echoPaneId = wb.topology.foreground.echoPaneId;
    const echoTerminal = wb.topology.foreground.echoTerminal;
    await proveEchoPtyPath(page, echoPaneId, () => wb.readTerminalScreen(echoTerminal));

    const workloadResults: WorkloadMeasurement[] = [];

    for (const workloadId of options.workloads) {
      console.error(`[workbench-94] Running workload "${workloadId}"...`);
      await placeWindowOnDisplay(app, refreshPlan.retinaDisplay, options.windowPt);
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
      const resourceMonitor = startDesktopResourceMonitor(processMap, options.cpuSampleIntervalMs);

      await page.waitForTimeout(options.steadyDurationMs);
      const countersAfter = wb.readWorkloadCounters();
      const afterProbe = await readStageProbeAndPanelCommits(page);
      const elapsedMs = Math.max(1, Date.now() - startedAt);
      const processes = await resourceMonitor.stop();
      const rafIntervals = await measureRafIntervals(page, options.steadyDurationMs);
      // Host daemon connects to the counting proxy, which holds the matching connections to the core one-to-one.
      const unixSockets = await sampleHostDaemonUnixSockets({
        hostDaemonPid: processMap.hostDaemonPid,
        hostCorePid: proxy.pid,
        hostSocketPath: proxy.socketPath,
      });
      const attach = { ...proxy.snapshot(), mountedTerminals: await mountedTerminalCount(page) };

      const effectiveRates = computeEffectiveWorkloadRates({
        elapsedMs,
        neighborFramesDelta: Math.max(
          0,
          countersAfter.neighbor.frames - countersBefore.neighbor.frames,
        ),
        neighborBytesDelta: Math.max(
          0,
          countersAfter.neighbor.bytes - countersBefore.neighbor.bytes,
        ),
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
        for (const target of k2pTargetsForRun) {
          const k2pOut = join(
            options.outDir,
            "key-to-pixel",
            `${workloadId}-${target.requestedHz}hz.json`,
          );
          const k2pResult = await measureEchoPaneKeyToPixel({
            app,
            page,
            mainPid: processMap.mainPid,
            echoPaneId,
            target,
            windowPt: options.windowPt,
            samples: options.k2pSamples,
            warmup: options.k2pWarmup,
            driver: options.k2pDriver,
            selectInputSource: options.selectInputSource,
            outputJsonPath: k2pOut,
            repoDir: REPO_DIR,
            sigoCommit: hostMeta.sigoCommit,
            workloadId,
          });
          keyToPixel.push(k2pResult);
        }
        await placeWindowOnDisplay(app, refreshPlan.retinaDisplay, options.windowPt, {
          stealFocus: options.k2pDriver === "hid",
        });
      }

      wb.setWorkloadMode("idle");
      await page.waitForTimeout(250);

      workloadResults.push({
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
      });
    }

    const finalDom = await readVerifiedDomTopology(page);
    const finalRuntime = await readRuntimeTopology(page);

    // Marginal background pane memory: add idle never-shown panes and compare steady footprints (SIGO-531).
    let marginal: Workbench94Report["marginal"];
    if (options.marginalPanes > 0) {
      console.error(
        `[workbench-94] Measuring marginal memory of ${options.marginalPanes} background panes...`,
      );
      wb.setWorkloadMode("idle");
      // Footprint is not monotonic right after load (late SAB compaction, lazy GC): collect garbage on the page, let it settle,
      // then sample, on both sides of the added panes.
      const cdp = await page.context().newCDPSession(page);
      const sample = async () => {
        await cdp.send("HeapProfiler.collectGarbage");
        await page.waitForTimeout(5_000);
        const monitor = startDesktopResourceMonitor(processMap, options.cpuSampleIntervalMs);
        await page.waitForTimeout(6_000);
        return monitor.stop();
      };
      await page.waitForTimeout(20_000);
      const mountedBefore = await mountedTerminalCount(page);
      const before = await sample();
      await wb.addBackgroundPanes(options.marginalPanes);
      const target = mountedBefore + options.marginalPanes;
      const deadline = Date.now() + 60_000;
      while ((await mountedTerminalCount(page)) < target && Date.now() < deadline) {
        await page.waitForTimeout(250);
      }
      const mountedAfter = await mountedTerminalCount(page);
      await waitForPresizeSettled(page);
      await page.waitForTimeout(5_000);
      await page.waitForTimeout(15_000);
      const after = await sample();
      await cdp.detach();
      marginal = {
        addedPanes: options.marginalPanes,
        mountedBefore,
        mountedAfter,
        beforeTotalMiB: before.totalClient.physicalFootprintMiB,
        afterTotalMiB: after.totalClient.physicalFootprintMiB,
        beforeRendererMiB: before.renderer.physicalFootprintMiB,
        afterRendererMiB: after.renderer.physicalFootprintMiB,
        beforeGpuMiB: before.gpu.physicalFootprintMiB,
        afterGpuMiB: after.gpu.physicalFootprintMiB,
        beforeCompanionMiB: before.companion.physicalFootprintMiB,
        afterCompanionMiB: after.companion.physicalFootprintMiB,
        perPaneMiB:
          (after.totalClient.physicalFootprintMiB - before.totalClient.physicalFootprintMiB) /
          Math.max(1, mountedAfter - mountedBefore),
      };
    }
    const report: Workbench94Report = workbench94ReportSchema.parse({
      schemaVersion: 1,
      ticket: options.ticket,
      mode: options.mode,
      measuredAt: new Date().toISOString(),
      env: {
        machine: hostMeta.machine,
        chip: hostMeta.chip,
        os: hostMeta.os,
        hcVersion: hostMeta.hcVersion,
        electronVersion,
        sigoCommit: hostMeta.sigoCommit,
        windowPt: options.windowPt,
        retinaDisplay: {
          name: refreshPlan.retinaDisplay.name,
          refreshHz: refreshPlan.retinaDisplay.refreshHz,
          scaleFactor: refreshPlan.retinaDisplay.scaleFactor,
        },
        connectedDisplays: displays,
      },
      topology: {
        configured: wb.topology.summary,
        verifiedDom: {
          mountedTabPanels: finalDom.mountedTabPanels,
          mountedPaneCards: finalDom.mountedPaneCards,
          mountedSurfaceCanvases: finalDom.mountedSurfaceCanvases,
          mountedExitBars: finalDom.mountedExitBars,
          runtimeMounted: finalRuntime.runtimeMounted,
          windowInnerPt: finalDom.windowInnerPt,
          devicePixelRatio: finalDom.devicePixelRatio,
        },
      },
      workloads: workloadResults,
      ...(marginal && { marginal }),
    });

    const jsonPath = options.jsonOut ?? join(options.outDir, "report.json");
    const mdPath = options.reportOut ?? join(options.outDir, "report.md");
    const markdown = renderWorkbench94MarkdownReport(report);

    await Promise.all([
      mkdir(dirname(jsonPath), { recursive: true }),
      mkdir(dirname(mdPath), { recursive: true }),
    ]);
    await writeFile(jsonPath, `${JSON.stringify(report, null, 2)}\n`, "utf8");
    await writeFile(mdPath, markdown, "utf8");

    console.error(`[workbench-94] Wrote JSON report: ${jsonPath}`);
    console.error(`[workbench-94] Wrote Markdown summary: ${mdPath}`);
    console.log(markdown);

    if (options.compareBaseline !== undefined) {
      const baselineRaw = await readFile(options.compareBaseline, "utf8");
      const baselineReport = workbench94ReportSchema.parse(JSON.parse(baselineRaw) as unknown);
      const comparisonMarkdown = renderWorkbench94ComparisonMarkdown(baselineReport, report);
      const comparisonPath = options.comparisonOut ?? join(options.outDir, "comparison.md");
      await mkdir(dirname(comparisonPath), { recursive: true });
      await writeFile(comparisonPath, comparisonMarkdown, "utf8");
      console.error(`[workbench-94] Wrote before/after comparison: ${comparisonPath}`);
      console.log(comparisonMarkdown);
    }
  } finally {
    process.off("SIGINT", onSignal);
    process.off("SIGTERM", onSignal);
    await cleanupAll();
  }
}

try {
  await main();
} catch (error: unknown) {
  console.error(error instanceof Error ? (error.stack ?? error.message) : error);
  process.exitCode = 1;
}

// Idle-state Desktop benchmark scenarios for ADR-0093 / SIGO-1140.
import { mkdirSync } from "node:fs";
import { join } from "node:path";

import type { z } from "zod";

import {
  paneMetricsSchema,
  prepareQuietLoad,
  resolveSigoForStack,
  sleepMs,
  startScenarioApp,
  waitForCondition,
  windowPlacementSchema,
  type ScenarioAppSession,
  type ScenarioContext,
} from "./idle-harness.ts";
import { sampleSteadyWindow } from "./idle-metrics.ts";
import {
  connectIdleMobileRelayClient,
  linkIdleAccountEnvironment,
  startIdleAccountService,
  type IdleLinkedAccount,
  type IdleMobileRelayClient,
} from "./idle-mobile-fixture.ts";
import type { IdleScenarioResult } from "./idle-types.ts";
import { captureMemorySnapshot, discoverWebKitHelperPids } from "./memory-sampler.ts";
import { startProductPathStack } from "./product-env.ts";

function placeholderVerdict(
  scenario: IdleScenarioResult["scenario"],
  measurement: IdleScenarioResult["measurement"],
  extras?: Partial<IdleScenarioResult>,
): IdleScenarioResult {
  return { scenario, verdict: "pass", reasons: [], measurement, ...extras };
}

export async function runForegroundIdleTerminal(
  ctx: ScenarioContext,
  outDir: string,
): Promise<IdleScenarioResult> {
  const dir = join(outDir, "foreground-idle-terminal");
  mkdirSync(dir, { recursive: true });
  const initialLoadBefore = await prepareQuietLoad(ctx);
  const session = await startScenarioApp({ ctx, scenarioDir: dir, panes: 1 });
  try {
    const measurement = await sampleSteadyWindow({
      durationSec: ctx.durationSec,
      warmupSec: ctx.warmupSec,
      resolveAppPids: () => [session.app.pid],
      daemonPids: [session.stack.daemonPid],
      corePids: [session.stack.corePid],
      webkitAppName: "Sigo",
      initialLoadBefore,
      ruleMode: "strict",
      readRuntimeMetrics: () => session.readMetrics(),
    });
    return placeholderVerdict("foreground-idle-terminal", measurement);
  } finally {
    await session.dispose();
  }
}

export async function runMenuOnlyDesktop(
  ctx: ScenarioContext,
  outDir: string,
): Promise<IdleScenarioResult> {
  const dir = join(outDir, "menu-only-desktop");
  mkdirSync(dir, { recursive: true });
  const initialLoadBefore = await prepareQuietLoad(ctx);
  const session = await startScenarioApp({ ctx, scenarioDir: dir, panes: 1 });
  try {
    await session.client.call("window.close");
    await waitForCondition(async () => {
      const placement = windowPlacementSchema.parse(await session.client.call("window.placement"));
      return !placement.visible;
    }, "main window hidden for menu-only scenario");
    await sleepMs(1_000);
    const measurement = await sampleSteadyWindow({
      durationSec: ctx.durationSec,
      warmupSec: ctx.warmupSec,
      resolveAppPids: () => [session.app.pid],
      daemonPids: [session.stack.daemonPid],
      corePids: [session.stack.corePid],
      webkitAppName: "Sigo",
      initialLoadBefore,
      ruleMode: "strict",
      readRuntimeMetrics: () => session.readMetrics(),
    });
    return placeholderVerdict("menu-only-desktop", measurement);
  } finally {
    await session.dispose();
  }
}

export async function runDisconnectedIdleHostDaemon(
  ctx: ScenarioContext,
  outDir: string,
): Promise<IdleScenarioResult> {
  const dir = join(outDir, "disconnected-idle-host-daemon");
  mkdirSync(dir, { recursive: true });
  const initialLoadBefore = await prepareQuietLoad(ctx);
  const stack = await startProductPathStack({
    ...(ctx.daemonBin !== undefined && { daemonBin: ctx.daemonBin }),
    logDir: join(dir, "logs"),
  });
  try {
    await sleepMs(1_000);
    const measurement = await sampleSteadyWindow({
      durationSec: ctx.durationSec,
      warmupSec: ctx.warmupSec,
      resolveAppPids: () => [],
      daemonPids: [stack.daemonPid],
      corePids: [stack.corePid],
      initialLoadBefore,
      ruleMode: "strict",
    });
    return placeholderVerdict("disconnected-idle-host-daemon", measurement);
  } finally {
    await stack.stop();
  }
}

function isPidAlive(pid: number): boolean {
  try {
    process.kill(pid, 0);
    return true;
  } catch (error: unknown) {
    return error instanceof Error && "code" in error && error.code === "EPERM";
  }
}

export async function runDesktopClosedMobileConnected(
  ctx: ScenarioContext,
  outDir: string,
): Promise<IdleScenarioResult> {
  const dir = join(outDir, "desktop-closed-mobile-connected");
  mkdirSync(dir, { recursive: true });
  const initialLoadBefore = await prepareQuietLoad(ctx);
  const account = await startIdleAccountService();
  let linked: IdleLinkedAccount | undefined;
  let session: Awaited<ReturnType<typeof startScenarioApp>> | undefined;
  let mobile: IdleMobileRelayClient | undefined;
  try {
    const sigoBin = resolveSigoForStack(ctx);
    session = await startScenarioApp({
      ctx,
      scenarioDir: dir,
      panes: 1,
      stackEnv: { SIGO_SERVICE_ORIGIN: account.service.origin.origin },
      beforeDaemon: async ({ root, stateDir, core }) => {
        linked = await linkIdleAccountEnvironment({
          account,
          sigoBin,
          root,
          stateDir,
          coreSocket: core.socketPath,
        });
      },
    });
    if (!linked) throw new Error("Linked Relay account fixture was not initialized.");
    mobile = await connectIdleMobileRelayClient({ account, linked });
    // Close the last workbench window, keeping Desktop alive in the menu bar and serving Mobile.
    const closed = await session.client.windowClose();
    if (closed.visible) throw new Error("Desktop last window remained visible after window.close.");
    await waitForCondition(
      async () => {
        const lifecycle = await session!.client.windowLifecycle();
        return !lifecycle.open && lifecycle.activeWork.length === 0;
      },
      "Desktop last window closed and window-only work released",
      15_000,
      100,
    );
    await sleepMs(500);
    if (!isPidAlive(session.app.pid)) {
      throw new Error(
        "Desktop app exited instead of staying menu-only after closing its last window.",
      );
    }
    if (!(await mobile.ping())) {
      throw new Error("Connected Relay mobile-style client lost its channel after Desktop closed.");
    }
    const measurement = await sampleSteadyWindow({
      durationSec: ctx.durationSec,
      warmupSec: ctx.warmupSec,
      resolveAppPids: () => [session!.app.pid],
      daemonPids: [session.stack.daemonPid],
      corePids: [session.stack.corePid],
      webkitAppName: "Sigo",
      initialLoadBefore,
      ruleMode: "strict",
      readRuntimeMetrics: () => session!.readMetrics(),
    });
    const desktopProcessRunning = isPidAlive(session.app.pid);
    const relayConnected = await mobile.ping();
    return placeholderVerdict("desktop-closed-mobile-connected", measurement, {
      mobileConnected: {
        desktopWindowClosed: !(await session.client.windowLifecycle()).open,
        desktopProcessRunning,
        relayConnected,
        clientKind: mobile.clientKind,
        limitation: mobile.limitation,
      },
    });
  } finally {
    mobile?.close();
    if (session) await session.dispose();
    await account.dispose();
  }
}

/** How long a pane must stay hidden before its hidden window may start. */
const HIDDEN_HOLD_MS = 2_000;

/**
 * Hides a pane and returns its metrics once it stays hidden. The layout owns visibility and applies
 * its state late during startup, which shows a pane again that was hidden before.
 */
async function hidePaneForGood(
  client: ScenarioAppSession["client"],
  paneId: string,
): Promise<z.infer<typeof paneMetricsSchema>> {
  const readMetrics = async () =>
    paneMetricsSchema.parse(await client.call("pane.metrics", { paneId }));
  for (let attempt = 0; attempt < 5; attempt += 1) {
    await client.dispatchIntent({ type: "setPaneVisibility", paneId, visible: false });
    const holdUntil = performance.now() + HIDDEN_HOLD_MS;
    let metrics = await readMetrics();
    while (!metrics.visible && performance.now() < holdUntil) {
      await sleepMs(100);
      metrics = await readMetrics();
    }
    if (!metrics.visible) return metrics;
  }
  throw new Error(`${paneId} does not stay hidden.`);
}

export async function runHiddenRestoredPane(
  ctx: ScenarioContext,
  outDir: string,
): Promise<IdleScenarioResult> {
  const dir = join(outDir, "hidden-restored-pane");
  mkdirSync(dir, { recursive: true });
  const initialLoadBefore = await prepareQuietLoad(ctx);
  const session = await startScenarioApp({ ctx, scenarioDir: dir, panes: 1 });
  try {
    const marker = "HIDDEN_STATE_42";
    const hiddenStartedAt = performance.now();
    const hiddenBefore = await hidePaneForGood(session.client, "pane-0");
    await session.client.dispatchIntent({
      type: "sendPaneInput",
      paneId: "pane-0",
      text: `printf '${marker}\\n'\r`,
    });
    await waitForCondition(
      async () => (await session.client.paneGridText("pane-0")).text.includes(marker),
      "hidden VT receives PTY output",
      10_000,
      100,
    );
    await sleepMs(500);
    const measurement = await sampleSteadyWindow({
      durationSec: ctx.durationSec,
      warmupSec: ctx.warmupSec,
      resolveAppPids: () => [session.app.pid],
      daemonPids: [session.stack.daemonPid],
      corePids: [session.stack.corePid],
      webkitAppName: "Sigo",
      initialLoadBefore,
      ruleMode: "strict",
      readRuntimeMetrics: () => session.readMetrics(),
    });
    const beforeRestore = paneMetricsSchema.parse(
      await session.client.call("pane.metrics", { paneId: "pane-0" }),
    );
    if (beforeRestore.visible)
      throw new Error("The pane was shown again during the hidden window; the run proves nothing.");
    const hiddenTotalDelta = Math.max(0, beforeRestore.renderCount - hiddenBefore.renderCount);
    await session.client.dispatchIntent({
      type: "setPaneVisibility",
      paneId: "pane-0",
      visible: true,
    });
    const afterRestore = await waitForCondition(
      async () => {
        const metrics = paneMetricsSchema.parse(
          await session.client.call("pane.metrics", { paneId: "pane-0" }),
        );
        return metrics.renderCount > beforeRestore.renderCount ? metrics : undefined;
      },
      "restored pane renders current state",
      10_000,
      50,
    );
    const stateCurrent = (await session.client.paneGridText("pane-0")).text.includes(marker);
    const hiddenDurationSec = Math.max(0.1, (performance.now() - hiddenStartedAt) / 1000);
    return placeholderVerdict("hidden-restored-pane", measurement, {
      hiddenRestore: {
        hiddenDurationSec: Math.round(hiddenDurationSec * 100) / 100,
        hiddenRenderCountDelta: hiddenTotalDelta,
        hiddenFrameSubmissions: hiddenTotalDelta,
        restoredRenderCountDelta: Math.max(0, afterRestore.renderCount - beforeRestore.renderCount),
        restoredStateCurrent: stateCurrent,
      },
    });
  } finally {
    await session.dispose();
  }
}

export async function runColdWebOpen(
  ctx: ScenarioContext,
  outDir: string,
): Promise<IdleScenarioResult> {
  const dir = join(outDir, "cold-web-open");
  mkdirSync(dir, { recursive: true });
  const initialLoadBefore = await prepareQuietLoad(ctx);
  const session = await startScenarioApp({ ctx, scenarioDir: dir, panes: 1 });
  try {
    await sleepMs(500);
    const idleMemory = captureMemorySnapshot({
      appPids: [session.app.pid],
      webkitHelpers: discoverWebKitHelperPids("Sigo"),
      daemonPid: session.stack.daemonPid,
      corePid: session.stack.corePid,
      role: "app",
      outPrefix: join(dir, "idle-before-web-open"),
    });
    const idlePhysicalFootprintMiB = idleMemory.appFootprintMiB;
    const webkitHelpersBeforeOpen = discoverWebKitHelperPids("Sigo").length;
    const startedAt = performance.now();
    const opened = await session.client.webviewOpenTab({ route: "/", title: "Sigo" });
    const openTabAckMs = performance.now() - startedAt;
    if (opened.presentation.kind !== "page") {
      throw new Error("Cold Web open did not select the page presentation for feedback.");
    }
    if (opened.host.kind === "ready") {
      throw new Error(
        "Cold Web open became ready synchronously before the native loading feedback state could appear.",
      );
    }
    await waitForCondition(
      async () => {
        const state = await session.client.webviewState();
        if (state.presentation.kind !== "page" || state.host.kind !== "ready") return false;
        try {
          return typeof (await session.client.webviewEval("document.readyState")) === "string";
        } catch {
          return false;
        }
      },
      "cold Web tab first actionable",
      20_000,
      100,
    );
    const firstActionableMs = performance.now() - startedAt;
    const webkitHelpersAfterOpen = discoverWebKitHelperPids("Sigo").length;
    const measurement = await sampleSteadyWindow({
      durationSec: ctx.durationSec,
      warmupSec: ctx.warmupSec,
      resolveAppPids: () => [session.app.pid],
      daemonPids: [session.stack.daemonPid],
      corePids: [session.stack.corePid],
      webkitAppName: "Sigo",
      initialLoadBefore,
      ruleMode: "strict",
      readRuntimeMetrics: () => session.readMetrics(),
    });
    return placeholderVerdict("cold-web-open", measurement, {
      coldWebOpen: {
        firstActionableMs: Math.round(firstActionableMs * 10) / 10,
        openTabAckMs: Math.round(openTabAckMs * 10) / 10,
        terminalStartupMs: session.startupElapsedMs,
        idlePhysicalFootprintMiB,
        webkitHelpersBeforeOpen,
        webkitHelpersAfterOpen,
        terminalOnlyWebkitUnallocated: webkitHelpersBeforeOpen === 0,
      },
    });
  } finally {
    await session.dispose();
  }
}

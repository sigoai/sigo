// Idle-state Desktop benchmark scenarios for ADR-0093 / SIGO-1140.
import { execFileSync } from "node:child_process";
import { mkdirSync } from "node:fs";
import { join } from "node:path";

import {
  paneMetricsSchema,
  prepareQuietLoad,
  resolveSigoForStack,
  sleepMs,
  spawnAttachedCliClient,
  startScenarioApp,
  waitForCondition,
  windowPlacementSchema,
  type ScenarioContext,
} from "./idle-harness.ts";
import { sampleSteadyWindow } from "./idle-metrics.ts";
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

function resolveTerminalSelector(
  ctx: ScenarioContext,
  root: string,
  stateDir: string,
  coreSocket: string,
): string {
  const sigoBin = resolveSigoForStack(ctx);
  const raw = execFileSync(sigoBin, ["terminal", "list", "--json"], {
    env: {
      ...process.env,
      HOME: root,
      SIGO_STATE_DIR: stateDir,
      HC_SOCKET: coreSocket,
      SIGO_PORT: "0",
      SIGO_RELAY_ORIGIN: "https://127.0.0.1:1",
    },
    encoding: "utf8",
    maxBuffer: 8 * 1024 * 1024,
    timeout: 15_000,
  });
  const parsed = JSON.parse(raw) as { terminals?: { selector?: string }[] };
  const selector = parsed.terminals?.[0]?.selector;
  if (!selector) throw new Error(`No terminal selector in sigo terminal list output: ${raw}`);
  return selector;
}

export async function runDesktopClosedMobileConnected(
  ctx: ScenarioContext,
  outDir: string,
): Promise<IdleScenarioResult> {
  const dir = join(outDir, "desktop-closed-mobile-connected");
  mkdirSync(dir, { recursive: true });
  const initialLoadBefore = await prepareQuietLoad(ctx);
  const session = await startScenarioApp({ ctx, scenarioDir: dir, panes: 1 });
  let client: ReturnType<typeof spawnAttachedCliClient> | undefined;
  try {
    const sigoBin = resolveSigoForStack(ctx);
    const selector = resolveTerminalSelector(
      ctx,
      session.stack.root,
      session.stack.stateDir,
      session.stack.core.socketPath,
    );
    client = spawnAttachedCliClient({ sigoBin, stack: session.stack, selector });
    await sleepMs(800);
    if (client.child.exitCode !== null || client.child.signalCode !== null) {
      throw new Error(
        `Connected remote client stand-in exited early (code=${String(client.child.exitCode)}).`,
      );
    }
    await session.closeApp();
    await sleepMs(500);
    if (client.child.exitCode !== null || client.child.signalCode !== null) {
      throw new Error("Connected client stand-in exited when Desktop closed.");
    }
    const measurement = await sampleSteadyWindow({
      durationSec: ctx.durationSec,
      warmupSec: ctx.warmupSec,
      resolveAppPids: () => [],
      daemonPids: [session.stack.daemonPid],
      corePids: [session.stack.corePid],
      initialLoadBefore,
      ruleMode: "strict",
    });
    return placeholderVerdict("desktop-closed-mobile-connected", measurement);
  } finally {
    if (client) await client.stop();
    await session.dispose();
  }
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
    await session.client.dispatchIntent({
      type: "setPaneVisibility",
      paneId: "pane-0",
      visible: false,
    });
    await sleepMs(200);
    const hiddenBefore = paneMetricsSchema.parse(
      await session.client.call("pane.metrics", { paneId: "pane-0" }),
    );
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
    if (!opened.visible)
      throw new Error("Cold Web open did not mark the surface visible for feedback.");
    await waitForCondition(
      async () => {
        const state = await session.client.webviewState();
        if (!state.mounted && !state.visible) return false;
        if (!state.ready) return false;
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

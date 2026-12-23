// Sleep/wake, daemon/core restart, and active multi-pane scenarios for ADR-0093 / SIGO-1140.
import { spawn, type ChildProcess } from "node:child_process";
import { existsSync, mkdirSync } from "node:fs";
import { join } from "node:path";

import {
  computerSnapshotSchema,
  paneMetricsSchema,
  prepareQuietLoad,
  resolveSigoForStack,
  sendInputAndWaitEcho,
  sleepMs,
  startScenarioApp,
  typeUntilEcho,
  waitForCondition,
  type ScenarioContext,
  type ScenarioAppSession,
} from "./idle-harness.ts";
import { sampleSteadyWindow } from "./idle-metrics.ts";
import type { IdleScenarioResult } from "./idle-types.ts";
import { medianOf, percentileRank } from "./metrics-parse.ts";
import { buildGridSpaceSeed, type ProductPathStack } from "./product-env.ts";
import { execHc, readCorePid, waitForPidExit } from "./shared/core.ts";

function result(
  scenario: IdleScenarioResult["scenario"],
  measurement: IdleScenarioResult["measurement"],
  extras: Partial<IdleScenarioResult>,
): IdleScenarioResult {
  return { scenario, verdict: "pass", reasons: [], measurement, ...extras };
}

export async function runSleepWake(
  ctx: ScenarioContext,
  outDir: string,
): Promise<IdleScenarioResult> {
  const dir = join(outDir, "sleep-wake");
  mkdirSync(dir, { recursive: true });
  const initialLoadBefore = await prepareQuietLoad(ctx);
  const session = await startScenarioApp({ ctx, scenarioDir: dir, panes: 1 });
  try {
    const inputBefore = await sendInputAndWaitEcho({
      client: session.client,
      marker: "SLEEP_WAKE_BEFORE",
    });
    if (!inputBefore) throw new Error("Foreground input failed before sleep/wake.");
    await session.client.call("core.power", { event: "suspend", atMs: Date.now() });
    const t0 = performance.now();
    await session.client.call("core.power", { event: "resume", atMs: Date.now() });
    await waitForCondition(
      async () => {
        const snap = await session.client.snapshot();
        const parsed = computerSnapshotSchema.parse(await session.client.call("computer.snapshot"));
        return snap.connectionState === "connected" && parsed.corePhase === "connected";
      },
      "sleep/wake connection recovery",
      20_000,
      100,
    );
    const inputRestored = await sendInputAndWaitEcho({
      client: session.client,
      marker: "SLEEP_WAKE_AFTER",
    });
    const elapsedMs = performance.now() - t0;
    const panesRestored = (await session.client.snapshot()).panes.length;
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
    return result("sleep-wake", measurement, {
      recovery: {
        kind: "sleep-wake",
        elapsedMs: Math.round(elapsedMs * 10) / 10,
        recovered: true,
        panesRestored,
        inputRestored,
        stateCurrent: inputRestored,
      },
    });
  } finally {
    await session.dispose();
  }
}

async function spawnReplacementDaemon(params: {
  readonly sigoBin: string;
  readonly stack: ProductPathStack;
  readonly logDir: string;
}): Promise<{ readonly child: ChildProcess; readonly pid: number }> {
  let stdout = "";
  const child = spawn(params.sigoBin, ["daemon", "run", "--json"], {
    cwd: params.stack.root,
    env: {
      ...params.stack.core.env,
      SIGO_STATE_DIR: params.stack.stateDir,
      SIGO_PORT: "0",
      SIGO_RELAY_ORIGIN: "https://127.0.0.1:1",
    },
    stdio: ["ignore", "pipe", "pipe"],
  });
  child.stdout?.on("data", (chunk: Buffer) => {
    stdout += chunk.toString("utf8");
  });
  const pid = child.pid;
  if (pid === undefined) throw new Error("Failed to spawn replacement Host daemon.");
  await waitForCondition(
    () => existsSync(params.stack.daemonSockPath) && stdout.includes('"daemon_ready"'),
    "replacement Host daemon ready",
    15_000,
    100,
  );
  void params.logDir;
  return { child, pid };
}

export async function runHostDaemonRestart(
  ctx: ScenarioContext,
  outDir: string,
): Promise<IdleScenarioResult> {
  const dir = join(outDir, "host-daemon-restart");
  mkdirSync(dir, { recursive: true });
  const initialLoadBefore = await prepareQuietLoad(ctx);
  const session = await startScenarioApp({ ctx, scenarioDir: dir, panes: 1 });
  let replacement: { child: ChildProcess; pid: number } | undefined;
  try {
    const inputBefore = await sendInputAndWaitEcho({
      client: session.client,
      marker: "HOST_RESTART_BEFORE",
    });
    if (!inputBefore) throw new Error("Input failed before Host daemon restart.");
    const sigoBin = resolveSigoForStack(ctx);
    const oldPid = session.stack.daemonPid;
    try {
      process.kill(oldPid, "SIGKILL");
    } catch {
      // Daemon may already be gone.
    }
    await waitForPidExit(oldPid, "old Host daemon", 10_000);
    replacement = await spawnReplacementDaemon({ sigoBin, stack: session.stack, logDir: dir });
    const t0 = performance.now();
    await waitForCondition(
      async () => {
        try {
          const status = (await session.client.call("daemon.hostStatus")) as { pid?: number };
          return status.pid === replacement?.pid;
        } catch {
          return false;
        }
      },
      "Desktop reconnect to replacement Host daemon",
      20_000,
      100,
    );
    const inputRestored = await typeUntilEcho({
      client: session.client,
      marker: "HOST_RESTART_AFTER",
      timeoutMs: 10_000,
    });
    const elapsedMs = performance.now() - t0;
    const panesRestored = (await session.client.snapshot()).panes.length;
    const measurement = await sampleSteadyWindow({
      durationSec: ctx.durationSec,
      warmupSec: ctx.warmupSec,
      resolveAppPids: () => [session.app.pid],
      daemonPids: [replacement.pid],
      corePids: [session.stack.corePid],
      webkitAppName: "Sigo",
      initialLoadBefore,
      ruleMode: "strict",
      readRuntimeMetrics: () => session.readMetrics(),
    });
    return result("host-daemon-restart", measurement, {
      recovery: {
        kind: "host-daemon-restart",
        elapsedMs: Math.round(elapsedMs * 10) / 10,
        recovered: true,
        panesRestored,
        inputRestored,
        stateCurrent: inputRestored,
      },
    });
  } finally {
    if (replacement) {
      replacement.child.kill("SIGTERM");
      await waitForPidExit(replacement.pid, "replacement Host daemon", 3_000).catch(() => {
        replacement?.child.kill("SIGKILL");
      });
    }
    await session.dispose();
  }
}

export async function runCoreRestart(
  ctx: ScenarioContext,
  outDir: string,
): Promise<IdleScenarioResult> {
  const dir = join(outDir, "core-restart");
  mkdirSync(dir, { recursive: true });
  const initialLoadBefore = await prepareQuietLoad(ctx);
  const session = await startScenarioApp({ ctx, scenarioDir: dir, panes: 1 });
  let newCorePid = 0;
  try {
    const inputBefore = await sendInputAndWaitEcho({
      client: session.client,
      marker: "CORE_RESTART_BEFORE",
    });
    if (!inputBefore) throw new Error("Input failed before core restart.");
    const oldCorePid = session.stack.corePid;
    try {
      execHc(session.stack.core, ["server", "stop"]);
    } catch {
      // Core may already be stopping.
    }
    await waitForPidExit(oldCorePid, "old herdr-core", 10_000).catch(() => {
      try {
        process.kill(oldCorePid, "SIGKILL");
      } catch {
        // Process already exited.
      }
    });
    execHc(session.stack.core, ["server", "start"]);
    newCorePid = readCorePid(session.stack.core);
    const marker = "CORE_RESTART_AFTER";
    const addr = await session.stack.spawnCleanShell("g10-core-restarted");
    await session.stack.seedLayout([
      buildGridSpaceSeed({
        spaceId: "g10-idle",
        spaceName: "IdleBench",
        tabId: "g10-tab",
        tabName: "Bench",
        addresses: [addr],
        cols: 1,
        rows: 1,
      }),
    ]);
    const t0 = performance.now();
    const inputRestored = await typeUntilEcho({
      client: session.client,
      marker,
      timeoutMs: 20_000,
    });
    const elapsedMs = performance.now() - t0;
    const panesRestored = (await session.client.snapshot()).panes.length;
    const measurement = await sampleSteadyWindow({
      durationSec: ctx.durationSec,
      warmupSec: ctx.warmupSec,
      resolveAppPids: () => [session.app.pid],
      daemonPids: [session.stack.daemonPid],
      corePids: [newCorePid],
      webkitAppName: "Sigo",
      initialLoadBefore,
      ruleMode: "strict",
      readRuntimeMetrics: () => session.readMetrics(),
    });
    return result("core-restart", measurement, {
      recovery: {
        kind: "core-restart",
        elapsedMs: Math.round(elapsedMs * 10) / 10,
        recovered: inputRestored && panesRestored > 0,
        panesRestored,
        inputRestored,
        stateCurrent: inputRestored,
      },
    });
  } finally {
    if (newCorePid > 0) {
      try {
        execHc(session.stack.core, ["server", "stop"]);
      } catch {
        // Core already stopped.
      }
      await waitForPidExit(newCorePid, "restarted herdr-core", 5_000).catch(() => {
        try {
          process.kill(newCorePid, "SIGKILL");
        } catch {
          // Already exited.
        }
      });
    }
    await session.dispose();
  }
}

async function measureKeyEchoLatency(
  session: ScenarioAppSession,
  paneId: string,
  samples = 8,
): Promise<{ p50Ms: number; p95Ms: number }> {
  const latencies: number[] = [];
  for (let i = 0; i < samples; i += 1) {
    const marker = `G10_KEY_${i}`;
    const startedAt = performance.now();
    const ok = await sendInputAndWaitEcho({
      client: session.client,
      paneId,
      marker,
      timeoutMs: 5_000,
    });
    if (ok) latencies.push(performance.now() - startedAt);
  }
  return {
    p50Ms: Math.round(medianOf(latencies) * 100) / 100,
    p95Ms: Math.round(percentileRank(latencies, 0.95) * 100) / 100,
  };
}

export async function runActiveMultipane(
  ctx: ScenarioContext,
  outDir: string,
): Promise<IdleScenarioResult> {
  const dir = join(outDir, "active-multipane");
  mkdirSync(dir, { recursive: true });
  const initialLoadBefore = await prepareQuietLoad(ctx);
  const session = await startScenarioApp({
    ctx,
    scenarioDir: dir,
    panes: 12,
    agents: true,
  });
  try {
    const paneIds = session.addrs.map((_, index) => `pane-${index}`);
    const keyLatency = await measureKeyEchoLatency(session, "pane-0");
    const beforeMetrics = await Promise.all(
      paneIds.map(async (paneId) =>
        paneMetricsSchema.parse(await session.client.call("pane.metrics", { paneId })),
      ),
    );
    const presentSamples: number[] = [];
    const poller = setInterval(() => {
      void Promise.all(
        paneIds.map((paneId) =>
          session.client
            .call("pane.metrics", { paneId })
            .then((raw) => {
              const metrics = paneMetricsSchema.parse(raw);
              if (metrics.lastPresentUs > 0) presentSamples.push(metrics.lastPresentUs / 1000);
            })
            .catch(() => undefined),
        ),
      );
    }, 500);
    let measurement: IdleScenarioResult["measurement"];
    try {
      measurement = await sampleSteadyWindow({
        durationSec: ctx.durationSec,
        warmupSec: ctx.warmupSec,
        resolveAppPids: () => [session.app.pid],
        daemonPids: [session.stack.daemonPid],
        corePids: [session.stack.corePid],
        webkitAppName: "Sigo",
        initialLoadBefore,
        ruleMode: "flood-aware",
        readRuntimeMetrics: () => session.readMetrics(),
      });
    } finally {
      clearInterval(poller);
    }
    await sleepMs(100);
    const afterMetrics = await Promise.all(
      paneIds.map(async (paneId) =>
        paneMetricsSchema.parse(await session.client.call("pane.metrics", { paneId })),
      ),
    );
    let outputBytes = 0;
    let renderCountDelta = 0;
    for (let i = 0; i < paneIds.length; i += 1) {
      outputBytes += Math.max(
        0,
        (afterMetrics[i]?.outputBytes ?? 0) - (beforeMetrics[i]?.outputBytes ?? 0),
      );
      renderCountDelta += Math.max(
        0,
        (afterMetrics[i]?.renderCount ?? 0) - (beforeMetrics[i]?.renderCount ?? 0),
      );
    }
    return result("active-multipane", measurement, {
      activeMultipane: {
        panes: paneIds.length,
        outputBytes,
        renderCountDelta,
        presentP50Ms: Math.round(medianOf(presentSamples) * 100) / 100,
        presentP95Ms: Math.round(percentileRank(presentSamples, 0.95) * 100) / 100,
        keyToEchoP50Ms: keyLatency.p50Ms,
        keyToEchoP95Ms: keyLatency.p95Ms,
      },
    });
  } finally {
    await session.dispose();
  }
}

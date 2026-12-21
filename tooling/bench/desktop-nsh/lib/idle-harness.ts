// Shared scenario helpers for the ADR-0093 idle/recovery benchmark gate (SIGO-1140).
import { spawn, type ChildProcess } from "node:child_process";
import { mkdirSync } from "node:fs";
import { join, resolve } from "node:path";

import { z } from "zod";

import type { NativeDesktopClient } from "../../../tests/desktop-native-fixture.ts";
import { runDriver } from "./native-driver.ts";
import { BENCH_ROOT } from "./product-env.ts";
import {
  buildGridSpaceSeed,
  launchPackagedNshApp,
  REPO_ROOT,
  resolveSigoDaemonBinary,
  startProductPathStack,
  type AppBuildMode,
  type LaunchedNshApp,
  type ProductPathStack,
} from "./product-env.ts";
import { waitForQuietMachine } from "./quiet-guard.ts";
import { runtimeMetricsSnapshotSchema, type RuntimeMetricsSnapshot } from "./runtime-metrics.ts";

export interface ScenarioContext {
  readonly outDir: string;
  readonly appBundlePath: string;
  readonly appMode: AppBuildMode;
  readonly daemonBin?: string;
  readonly durationSec: number;
  readonly warmupSec: number;
  readonly maxLoad?: number;
  readonly skipQuietWait?: boolean;
}

export const computerSnapshotSchema = z.object({
  servicePhase: z.string(),
  daemonHolder: z.string(),
  daemonPid: z.number(),
  transportBannerVisible: z.boolean(),
  corePhase: z.string(),
  powerState: z.string(),
  inputAllowed: z.boolean(),
  windowOpen: z.boolean(),
});
export type ScenarioComputerSnapshot = z.infer<typeof computerSnapshotSchema>;

export const windowPlacementSchema = z.object({
  visible: z.boolean(),
  bounds: z
    .object({ x: z.number(), y: z.number(), width: z.number(), height: z.number() })
    .nullable(),
});
export const paneMetricsSchema = z.object({
  paneId: z.string(),
  visible: z.boolean(),
  focused: z.boolean(),
  renderCount: z.number(),
  renderThreadAlive: z.boolean(),
  controlState: z.string(),
  lastPresentUs: z.number(),
  outputBytes: z.number(),
});

export interface ScenarioAppSession {
  readonly stack: ProductPathStack;
  readonly app: LaunchedNshApp;
  readonly client: NativeDesktopClient;
  readonly addrs: readonly string[];
  readonly startupElapsedMs: number;
  readMetrics(): Promise<RuntimeMetricsSnapshot>;
  waitConnected(panes?: number, timeoutMs?: number): Promise<void>;
  closeApp(): Promise<void>;
  dispose(): Promise<void>;
}

export function sleepMs(ms: number): Promise<void> {
  return new Promise((resolveSleep) => setTimeout(resolveSleep, ms));
}

export async function waitForCondition<T>(
  probe: () => T | undefined | null | false | Promise<T | undefined | null | false>,
  description: string,
  timeoutMs = 20_000,
  intervalMs = 100,
): Promise<T> {
  const deadline = Date.now() + timeoutMs;
  let lastError: unknown;
  while (Date.now() < deadline) {
    try {
      const value = await probe();
      if (value) return value;
    } catch (error: unknown) {
      lastError = error;
    }
    await sleepMs(intervalMs);
  }
  const suffix = lastError instanceof Error ? ` Last error: ${lastError.message}` : "";
  throw new Error(`Timed out waiting for ${description}.${suffix}`);
}

export async function prepareQuietLoad(ctx: ScenarioContext): Promise<number> {
  return waitForQuietMachine({
    ...(ctx.maxLoad !== undefined && { maxLoad: ctx.maxLoad }),
    ...(ctx.skipQuietWait !== undefined && { skipWait: ctx.skipQuietWait }),
  });
}

export async function assertAutomationClient(app: LaunchedNshApp): Promise<NativeDesktopClient> {
  if (!app.client) {
    throw new Error(
      "Idle/recovery gate requires the automation build (`--mode automation`) for measurement hooks and UI scenario control.",
    );
  }
  return app.client;
}

/** Starts an isolated core+Host daemon stack and packaged app with a seeded pane grid. */
export async function startScenarioApp(params: {
  readonly ctx: ScenarioContext;
  readonly scenarioDir: string;
  readonly panes?: number;
  readonly appEnv?: Record<string, string>;
  readonly agents?: boolean;
}): Promise<ScenarioAppSession> {
  const panes = params.panes ?? 1;
  mkdirSync(params.scenarioDir, { recursive: true });
  const stack = await startProductPathStack({
    ...(params.ctx.daemonBin !== undefined && { daemonBin: params.ctx.daemonBin }),
    logDir: join(params.scenarioDir, "logs"),
  });
  let app: LaunchedNshApp | undefined;
  try {
    const addrs: string[] = [];
    for (let i = 0; i < panes; i += 1) {
      if (params.agents) {
        const script = join(BENCH_ROOT, "helpers/steady-agent.py");
        addrs.push(
          await stack.spawnCommand(`g10-agent-${i}`, [
            "python3",
            script,
            String(i),
            String(params.ctx.durationSec + params.ctx.warmupSec + 45),
            "4.0",
          ]),
        );
      } else {
        addrs.push(await stack.spawnCleanShell(`g10-${panes}p-${i}`));
      }
    }
    await stack.seedLayout([
      buildGridSpaceSeed({
        spaceId: "g10-idle",
        spaceName: "IdleBench",
        tabId: "g10-tab",
        tabName: "Bench",
        addresses: addrs,
        cols: panes === 1 ? 1 : Math.min(4, panes),
        rows: Math.ceil(panes / Math.min(4, panes)),
      }),
    ]);
    const launchStartedAt = performance.now();
    let startupElapsedMs = 0;
    app = await launchPackagedNshApp({
      stack,
      appBundlePath: params.ctx.appBundlePath,
      mode: params.ctx.appMode,
      env: { SIGO_PRESENT_MODE: "immediate", ...params.appEnv },
      waitForPanes: true,
    });
    const client = await assertAutomationClient(app);
    const session: ScenarioAppSession = {
      stack,
      app,
      client,
      addrs,
      get startupElapsedMs() {
        return startupElapsedMs;
      },
      async readMetrics() {
        return runtimeMetricsSnapshotSchema.parse(
          await client.call("test.runtimeMetrics.snapshot"),
        );
      },
      async waitConnected(expectedPanes = panes, timeoutMs = 20_000) {
        await waitForCondition(
          async () => {
            const snap = await client.snapshot();
            return snap.connectionState === "connected" && snap.panes.length >= expectedPanes;
          },
          `${expectedPanes} connected pane(s)`,
          timeoutMs,
        );
      },
      async closeApp() {
        if (app) {
          await app.close();
          app = undefined;
        }
      },
      async dispose() {
        if (app) {
          await app.close().catch(() => undefined);
          app = undefined;
        }
        await stack.stop();
      },
    };
    await session.waitConnected(panes);
    startupElapsedMs = Math.round((performance.now() - launchStartedAt) * 10) / 10;
    try {
      runDriver(["move-resize", String(app.pid), "160", "100", "1200", "800"]);
      runDriver(["activate", String(app.pid)]);
    } catch {
      // Headless or locked displays skip native placement; metrics still validate.
    }
    return session;
  } catch (error: unknown) {
    if (app) await app.close().catch(() => undefined);
    await stack.stop().catch(() => undefined);
    throw error;
  }
}

/** Sends pane input and waits for the resulting echo marker in the rendered grid. */
export async function sendInputAndWaitEcho(params: {
  readonly client: NativeDesktopClient;
  readonly paneId?: string;
  readonly marker: string;
  readonly timeoutMs?: number;
}): Promise<boolean> {
  const paneId = params.paneId ?? "pane-0";
  await params.client.dispatchIntent({
    type: "sendPaneInput",
    paneId,
    text: `printf '${params.marker}\\n'\r`,
  });
  try {
    await waitForCondition(
      async () => (await params.client.paneGridText(paneId)).text.includes(params.marker),
      `echo marker ${params.marker}`,
      params.timeoutMs ?? 10_000,
      50,
    );
    return true;
  } catch {
    return false;
  }
}

/** Spawns `sigo terminal attach` in a PTY as a persistent connected client stand-in. */
export function spawnAttachedCliClient(params: {
  readonly sigoBin: string;
  readonly stack: ProductPathStack;
  readonly selector: string;
}): { readonly child: ChildProcess; stop(): Promise<void> } {
  const ptyScript = resolve(REPO_ROOT, "tooling/tests/cli-attach-pty.py");
  const child = spawn(
    "python3",
    [ptyScript, params.sigoBin, "terminal", "attach", params.selector, "--json"],
    {
      env: {
        ...params.stack.core.env,
        HOME: params.stack.root,
        SIGO_STATE_DIR: params.stack.stateDir,
        HC_SOCKET: params.stack.core.socketPath,
        PATH: process.env.PATH ?? "/usr/bin:/bin:/usr/sbin:/sbin",
        SIGO_PORT: "0",
      },
      stdio: ["pipe", "pipe", "pipe"],
    },
  );
  child.stdin?.on("error", () => undefined);
  return {
    child,
    async stop() {
      if (child.exitCode === null && child.signalCode === null) {
        try {
          child.stdin?.end("stop\n");
        } catch {
          // PTY wrapper may already be gone.
        }
        await sleepMs(300);
        if (child.exitCode === null && child.signalCode === null) {
          child.kill("SIGTERM");
          await sleepMs(300);
        }
        if (child.exitCode === null && child.signalCode === null) child.kill("SIGKILL");
      }
    },
  };
}

export function resolveSigoForStack(ctx: ScenarioContext): string {
  return resolveSigoDaemonBinary(ctx.daemonBin);
}

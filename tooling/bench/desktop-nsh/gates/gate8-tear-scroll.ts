// Gate 8c (windowed & native fullscreen tearing) and Gate 8d (120 Hz smooth inertial scrollback).
import { mkdirSync } from "node:fs";
import { join } from "node:path";

import { gridPaneRoi, screenCenterOf } from "../lib/geometry.ts";
import { percentileRank } from "../lib/metrics-parse.ts";
import { auditTearFrames, runDriver, spawnDriverCapture } from "../lib/native-driver.ts";
import { startPanePresentPoller } from "../lib/pane-poller.ts";
import {
  BENCH_ROOT,
  buildGridSpaceSeed,
  launchPackagedNshApp,
  startProductPathStack,
  type AppBuildMode,
} from "../lib/product-env.ts";
import { startQuietSampler, waitForQuietMachine } from "../lib/quiet-guard.ts";
import { ADR0087_THRESHOLDS } from "../lib/thresholds.ts";
import type { ScrollAudit, TearAudit } from "../lib/types.ts";

export interface Gate8SubcheckContext {
  readonly appBundlePath: string;
  readonly appMode: AppBuildMode;
  readonly daemonBin?: string;
  readonly maxLoad?: number;
  readonly skipQuietWait?: boolean;
}

const ORIGIN = { x: 200, y: 120 } as const;
const WINDOW_W = 1200;
const WINDOW_H = 800;

function waitForCapture(child: ReturnType<typeof spawnDriverCapture>): Promise<void> {
  return new Promise((resolveExit, rejectExit) => {
    child.once("error", rejectExit);
    child.once("close", (code) => {
      if (code === 0) resolveExit();
      else rejectExit(new Error(`capture-frames exited with code ${String(code)}`));
    });
  });
}

export async function runTearCase(params: {
  readonly ctx: Gate8SubcheckContext;
  readonly gateDir: string;
  readonly label: string;
  readonly presentMode: "immediate" | "fifo";
  readonly fullscreen: boolean;
}): Promise<TearAudit> {
  const preRunLoadBefore = await waitForQuietMachine({
    ...(params.ctx.maxLoad !== undefined && { maxLoad: params.ctx.maxLoad }),
    ...(params.ctx.skipQuietWait !== undefined && { skipWait: params.ctx.skipQuietWait }),
  });
  const dir = join(params.gateDir, `tear-${params.label}`);
  const framesDir = join(dir, "frames");
  mkdirSync(framesDir, { recursive: true });
  const stack = await startProductPathStack({
    ...(params.ctx.daemonBin !== undefined && { daemonBin: params.ctx.daemonBin }),
    logDir: dir,
  });

  try {
    const addr = await stack.spawnCommand(`g8-tear-${params.label}`, [
      "python3",
      join(BENCH_ROOT, "helpers/tear-pattern.py"),
      "20",
      "240",
    ]);
    await stack.seedLayout([
      buildGridSpaceSeed({
        spaceId: "g8-tear",
        spaceName: "Tear",
        tabId: "tab-0",
        tabName: "Tear",
        addresses: [addr],
        cols: 1,
        rows: 1,
      }),
    ]);

    const app = await launchPackagedNshApp({
      stack,
      appBundlePath: params.ctx.appBundlePath,
      mode: params.ctx.appMode,
      env: { SIGO_PRESENT_MODE: params.presentMode },
    });

    try {
      if (app.client) {
        await app.client.layoutDispatchIntent({ type: "toggleSidebar" });
      }
      runDriver([
        "move-resize",
        String(app.pid),
        String(ORIGIN.x),
        String(ORIGIN.y),
        String(WINDOW_W),
        String(WINDOW_H),
      ]);
      runDriver(["activate", String(app.pid)]);
      await new Promise((r) => setTimeout(r, 800));
      if (params.fullscreen) {
        // Trigger native macOS fullscreen via Cmd+Ctrl+F (kVK_ANSI_F = 3).
        runDriver(["key", "3", "cmd,ctrl"]);
        await new Promise((r) => setTimeout(r, 3_500));
      }

      const quietSampler = startQuietSampler({
        roles: { appPids: [app.pid], daemonPids: [stack.daemonPid], corePids: [stack.corePid] },
        ruleMode: "strict",
        initialLoadBefore: preRunLoadBefore,
      });
      const capture = spawnDriverCapture({
        pid: app.pid,
        durationMs: 2_500,
        fps: 120,
        outDir: framesDir,
        display: params.fullscreen,
      });
      await waitForCapture(capture);
      const quiet = await quietSampler.stop();
      if (params.fullscreen) {
        runDriver(["key", "3", "cmd,ctrl"]);
        await new Promise((r) => setTimeout(r, 1_500));
      }

      const audit = auditTearFrames(framesDir, join(dir, "audit.json"));
      return {
        label: params.label,
        presentMode: params.presentMode,
        fullscreen: params.fullscreen,
        framesTotal: audit.frames_total,
        validBarFrames: audit.valid_bar_frames,
        tornFrames: audit.torn_frames,
        pass: audit.pass,
        quiet,
      };
    } finally {
      await app.close();
    }
  } finally {
    await stack.stop();
  }
}

export async function runInertialScroll(
  ctx: Gate8SubcheckContext,
  gateDir: string,
): Promise<ScrollAudit> {
  const preRunLoadBefore = await waitForQuietMachine({
    ...(ctx.maxLoad !== undefined && { maxLoad: ctx.maxLoad }),
    ...(ctx.skipQuietWait !== undefined && { skipWait: ctx.skipQuietWait }),
  });
  const dir = join(gateDir, "scroll");
  mkdirSync(dir, { recursive: true });
  const stack = await startProductPathStack({
    ...(ctx.daemonBin !== undefined && { daemonBin: ctx.daemonBin }),
    logDir: dir,
  });

  try {
    const addr = await stack.spawnCommand("g8-scroll", [
      "/bin/sh",
      "-c",
      `python3 '${join(BENCH_ROOT, "helpers/fill-scrollback.py")}' 5000; exec /bin/zsh -f`,
    ]);
    await stack.seedLayout([
      buildGridSpaceSeed({
        spaceId: "g8-scroll",
        spaceName: "Scroll",
        tabId: "tab-0",
        tabName: "Scroll",
        addresses: [addr],
        cols: 1,
        rows: 1,
      }),
    ]);

    const app = await launchPackagedNshApp({
      stack,
      appBundlePath: ctx.appBundlePath,
      mode: ctx.appMode,
      env: { SIGO_PRESENT_MODE: "immediate" },
    });

    try {
      let sidebarCollapsed = false;
      if (app.client) {
        const snap = await app.client.layoutDispatchIntent({ type: "toggleSidebar" });
        sidebarCollapsed = snap.sidebarCollapsed;
      }
      runDriver([
        "move-resize",
        String(app.pid),
        String(ORIGIN.x),
        String(ORIGIN.y),
        String(WINDOW_W),
        String(WINDOW_H),
      ]);
      runDriver(["activate", String(app.pid)]);
      await new Promise((r) => setTimeout(r, 2_000));

      const roi = gridPaneRoi(
        { windowWidth: WINDOW_W, windowHeight: WINDOW_H, sidebarCollapsed, hasLayoutTree: true },
        1,
        1,
        0,
        0,
      );
      const center = screenCenterOf(ORIGIN, roi);
      const beforeFrames = app.client ? (await app.client.paneMetrics("pane-0")).renderCount : 0;

      const poller = startPanePresentPoller({
        client: app.client,
        paneIds: ["pane-0"],
        intervalMs: 25,
      });

      const quietSampler = startQuietSampler({
        roles: { appPids: [app.pid], daemonPids: [stack.daemonPid], corePids: [stack.corePid] },
        ruleMode: "strict",
        initialLoadBefore: preRunLoadBefore,
      });
      runDriver(["activate", String(app.pid)]);
      runDriver([
        "inertial-scroll",
        String(center.x),
        String(center.y),
        "42.0",
        "0.96",
        "140",
        "8",
      ]);
      await new Promise((r) => setTimeout(r, 800));
      const presentSamplesMs = await poller.stop();
      const quiet = await quietSampler.stop();

      const afterFrames = app.client ? (await app.client.paneMetrics("pane-0")).renderCount : 0;
      if (app.client && afterFrames === beforeFrames) {
        throw new Error(
          "Inertial scroll rendered no frames: the scroll did not reach the pane. Keep other apps in the background and rerun.",
        );
      }
      await new Promise((r) => setTimeout(r, 1_000));
      const idleStart = app.client ? (await app.client.paneMetrics("pane-0")).renderCount : 0;
      await new Promise((r) => setTimeout(r, 2_000));
      const idleEnd = app.client ? (await app.client.paneMetrics("pane-0")).renderCount : 0;
      const idleFps = Math.round(((idleEnd - idleStart) / 2) * 100) / 100;

      const p50 = Math.round(percentileRank(presentSamplesMs, 0.5) * 100) / 100;
      const p95 = Math.round(percentileRank(presentSamplesMs, 0.95) * 100) / 100;
      return {
        framesRendered: Math.max(0, afterFrames - beforeFrames),
        presentP50Ms: p50,
        presentP95Ms: p95,
        idleFpsAfterSettle: idleFps,
        pass:
          p95 <= ADR0087_THRESHOLDS.frameBudget120HzMs && idleFps <= ADR0087_THRESHOLDS.idleMaxFps,
        quiet,
      };
    } finally {
      await app.close();
    }
  } finally {
    await stack.stop();
  }
}

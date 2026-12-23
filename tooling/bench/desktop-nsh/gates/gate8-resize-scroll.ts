// Gate 8: Live window resize, native sigo.divider drag, windowed & native fullscreen tearing,
// and smooth 120 Hz inertial scrollback on packaged production Sigo.app (ADR-0087, SIGO-1058).
import { existsSync, mkdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";

import { twoPaneDividerDragPoints } from "../lib/geometry.ts";
import { percentileRank } from "../lib/metrics-parse.ts";
import { auditResizeFrames, runDriver, spawnDriverCapture } from "../lib/native-driver.ts";
import { startPanePresentPoller } from "../lib/pane-poller.ts";
import {
  BENCH_ROOT,
  buildGridSpaceSeed,
  launchPackagedNshApp,
  startProductPathStack,
  type AppBuildMode,
} from "../lib/product-env.ts";
import { mergeQuietMetadata, startQuietSampler, waitForQuietMachine } from "../lib/quiet-guard.ts";
import { ADR0087_THRESHOLDS, evaluateGate8 } from "../lib/thresholds.ts";
import type { Gate8Result, ResizeAudit, TearAudit } from "../lib/types.ts";
import { runInertialScroll, runTearCase } from "./gate8-tear-scroll.ts";

export interface Gate8Options {
  readonly outDir: string;
  readonly appBundlePath: string;
  readonly appMode: AppBuildMode;
  readonly daemonBin?: string;
  readonly subchecks?: readonly ("resize" | "divider" | "tear" | "scroll")[];
  readonly includeFifoTear?: boolean;
  readonly maxLoad?: number;
  readonly skipQuietWait?: boolean;
}

const ORIGIN = { x: 200, y: 120 } as const;
const WINDOW_W = 1200;
const WINDOW_H = 800;

function waitForChild(child: ReturnType<typeof spawnDriverCapture>): Promise<void> {
  return new Promise((resolveExit, rejectExit) => {
    child.once("error", rejectExit);
    child.once("close", (code) => {
      if (code === 0) resolveExit();
      else rejectExit(new Error(`capture-frames exited with code ${String(code)}`));
    });
  });
}

async function runWindowResize(options: Gate8Options, gateDir: string): Promise<ResizeAudit> {
  const preRunLoadBefore = await waitForQuietMachine({
    ...(options.maxLoad !== undefined && { maxLoad: options.maxLoad }),
    ...(options.skipQuietWait !== undefined && { skipWait: options.skipQuietWait }),
  });
  const dir = join(gateDir, "resize");
  const framesDir = join(dir, "frames");
  mkdirSync(framesDir, { recursive: true });
  const stack = await startProductPathStack({
    ...(options.daemonBin !== undefined && { daemonBin: options.daemonBin }),
    logDir: dir,
  });

  try {
    const addr = await stack.spawnCommand("g8-resize", [
      "/bin/sh",
      "-c",
      `python3 '${join(BENCH_ROOT, "helpers/fill-scrollback.py")}' 80; exec /bin/zsh -f`,
    ]);
    await stack.seedLayout([
      buildGridSpaceSeed({
        spaceId: "g8-resize",
        spaceName: "Resize",
        tabId: "tab-0",
        tabName: "Resize",
        addresses: [addr],
        cols: 1,
        rows: 1,
      }),
    ]);

    const app = await launchPackagedNshApp({
      stack,
      appBundlePath: options.appBundlePath,
      mode: options.appMode,
      env: { SIGO_PRESENT_MODE: "immediate" },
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
      await new Promise((r) => setTimeout(r, 1_000));

      const beforeLive = app.client
        ? (await app.client.layoutSnapshot()).liveResizePresentCount
        : 0;
      const poller = startPanePresentPoller({
        client: app.client,
        paneIds: ["pane-0"],
        intervalMs: 40,
      });

      const quietSampler = startQuietSampler({
        roles: { appPids: [app.pid], daemonPids: [stack.daemonPid], corePids: [stack.corePid] },
        ruleMode: "strict",
        initialLoadBefore: preRunLoadBefore,
      });

      const capture = spawnDriverCapture({
        pid: app.pid,
        durationMs: 3_200,
        fps: 120,
        outDir: framesDir,
      });
      await new Promise((r) => setTimeout(r, 300));
      runDriver([
        "resize-sweep",
        String(app.pid),
        String(ORIGIN.x),
        String(ORIGIN.y),
        String(WINDOW_W),
        String(WINDOW_H),
        "760",
        "540",
        "120",
        "8",
      ]);
      await waitForChild(capture);
      const presentSamplesMs = await poller.stop();
      const quiet = await quietSampler.stop();
      const afterLive = app.client ? (await app.client.layoutSnapshot()).liveResizePresentCount : 0;
      const audit = auditResizeFrames(framesDir, join(dir, "audit.json"));
      const p50 = Math.round(percentileRank(presentSamplesMs, 0.5) * 100) / 100;
      const p95 = Math.round(percentileRank(presentSamplesMs, 0.95) * 100) / 100;

      return {
        framesTotal: audit.frames_total,
        sizeChanges: audit.size_changes,
        dividerFramesDetected: audit.divider_frames_detected,
        dividerSpanPx: audit.divider_span_px,
        blankFrames: audit.blank_frames,
        staleFrames: audit.stale_after_size_change,
        presentP50Ms: p50,
        presentP95Ms: p95,
        liveResizePresentCount: Math.max(0, afterLive - beforeLive),
        pass: audit.pass && p95 <= ADR0087_THRESHOLDS.frameBudget120HzMs,
        quiet,
      };
    } finally {
      await app.close();
    }
  } finally {
    await stack.stop();
  }
}

async function runDividerDrag(options: Gate8Options, gateDir: string): Promise<ResizeAudit> {
  const preRunLoadBefore = await waitForQuietMachine({
    ...(options.maxLoad !== undefined && { maxLoad: options.maxLoad }),
    ...(options.skipQuietWait !== undefined && { skipWait: options.skipQuietWait }),
  });
  const dir = join(gateDir, "divider");
  const framesDir = join(dir, "frames");
  mkdirSync(framesDir, { recursive: true });
  const stack = await startProductPathStack({
    ...(options.daemonBin !== undefined && { daemonBin: options.daemonBin }),
    logDir: dir,
  });

  try {
    const script = `python3 '${join(BENCH_ROOT, "helpers/fill-scrollback.py")}' 80; exec /bin/zsh -f`;
    const leftAddr = await stack.spawnCommand("g8-div-0", ["/bin/sh", "-c", script]);
    const rightAddr = await stack.spawnCommand("g8-div-1", ["/bin/sh", "-c", script]);
    await stack.seedLayout([
      buildGridSpaceSeed({
        spaceId: "g8-divider",
        spaceName: "Divider",
        tabId: "tab-0",
        tabName: "Split",
        addresses: [leftAddr, rightAddr],
        cols: 2,
        rows: 1,
      }),
    ]);

    const app = await launchPackagedNshApp({
      stack,
      appBundlePath: options.appBundlePath,
      mode: options.appMode,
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
      await new Promise((r) => setTimeout(r, 1_200));

      const beforeDrag = await app.client?.layoutSnapshot();
      const beforeLive = beforeDrag?.liveResizePresentCount ?? 0;
      const poller = startPanePresentPoller({
        client: app.client,
        paneIds: ["pane-0", "pane-1"],
        intervalMs: 40,
      });

      const quietSampler = startQuietSampler({
        roles: { appPids: [app.pid], daemonPids: [stack.daemonPid], corePids: [stack.corePid] },
        ruleMode: "strict",
        initialLoadBefore: preRunLoadBefore,
      });

      const drag = twoPaneDividerDragPoints(
        ORIGIN,
        { windowWidth: WINDOW_W, windowHeight: WINDOW_H, sidebarCollapsed, hasLayoutTree: true },
        -240,
      );

      const capture = spawnDriverCapture({
        pid: app.pid,
        durationMs: 4_200,
        fps: 120,
        outDir: framesDir,
      });
      const firstFrame = join(framesDir, "frame-0000.png");
      for (let attempts = 0; attempts < 60 && !existsSync(firstFrame); attempts++) {
        await new Promise((resolveFrame) => setTimeout(resolveFrame, 25));
      }
      if (!existsSync(firstFrame)) {
        capture.kill();
        throw new Error("Screen capture did not start before the divider drag.");
      }
      // Another app that came forward since the window was set up keeps the drag from reaching it.
      runDriver(["activate", String(app.pid)]);
      runDriver([
        "drag-divider",
        String(drag.start.x),
        String(drag.start.y),
        String(drag.target.x),
        String(drag.target.y),
        "110",
        "8",
        "--one-way",
      ]);
      await waitForChild(capture);
      const presentSamplesMs = await poller.stop();
      const quiet = await quietSampler.stop();
      const afterDrag = await app.client?.layoutSnapshot();
      const afterLive = afterDrag?.liveResizePresentCount ?? 0;
      const beforeRight = beforeDrag?.stagePanes?.find((pane) => pane.paneId === "pane-1");
      if (beforeRight) {
        const afterRight = afterDrag?.stagePanes?.find((pane) => pane.paneId === "pane-1");
        const beforeSpan = beforeRight.x + beforeRight.width;
        const afterSpan = afterRight ? afterRight.x + afterRight.width : 0;
        if (Math.abs(beforeSpan - afterSpan) > 1) {
          throw new Error(
            `Divider drag changed the pane stage span from ${beforeSpan} to ${afterSpan} pt.`,
          );
        }
      }
      const audit = auditResizeFrames(framesDir, join(dir, "audit.json"), true);
      if (audit.divider_frames_detected < 8 || audit.divider_span_px < 120) {
        throw new Error(
          `Divider drag tracked ${audit.divider_frames_detected} frames over ${audit.divider_span_px} px. A span of 0 px means the drag did not reach the divider: keep other apps in the background and rerun.`,
        );
      }
      if (audit.divider_reversal_px > 3) {
        throw new Error(`Divider reversed ${audit.divider_reversal_px} px during a leftward drag.`);
      }
      const editWrites = (afterDrag?.editWriteCount ?? 0) - (beforeDrag?.editWriteCount ?? 0);
      if (beforeDrag && afterDrag && editWrites !== 1) {
        throw new Error(
          `Divider drag must persist exactly one layout edit after release, got ${editWrites}.`,
        );
      }
      const p50 = Math.round(percentileRank(presentSamplesMs, 0.5) * 100) / 100;
      const p95 = Math.round(percentileRank(presentSamplesMs, 0.95) * 100) / 100;

      return {
        framesTotal: audit.frames_total,
        sizeChanges: audit.size_changes,
        dividerFramesDetected: audit.divider_frames_detected,
        dividerSpanPx: audit.divider_span_px,
        blankFrames: audit.blank_frames,
        staleFrames: audit.stale_after_size_change,
        presentP50Ms: p50,
        presentP95Ms: p95,
        liveResizePresentCount: Math.max(0, afterLive - beforeLive),
        pass:
          audit.pass && audit.divider_span_px > 0 && p95 <= ADR0087_THRESHOLDS.frameBudget120HzMs,
        quiet,
      };
    } finally {
      await app.close();
    }
  } finally {
    await stack.stop();
  }
}

/** Run ADR-0087 Gate 8 (live window resize, sigo.divider drag, tearing, inertial scrollback). */
export async function runGate8(options: Gate8Options): Promise<Gate8Result> {
  const gateDir = join(options.outDir, "gate8");
  mkdirSync(gateDir, { recursive: true });
  const wanted = new Set(options.subchecks ?? ["resize", "divider", "tear", "scroll"]);

  const windowResize = wanted.has("resize") ? await runWindowResize(options, gateDir) : undefined;
  const dividerDrag = wanted.has("divider") ? await runDividerDrag(options, gateDir) : undefined;
  const tearing: TearAudit[] = [];
  if (wanted.has("tear")) {
    tearing.push(
      await runTearCase({
        ctx: options,
        gateDir,
        label: "windowed-immediate",
        presentMode: "immediate",
        fullscreen: false,
      }),
    );
    tearing.push(
      await runTearCase({
        ctx: options,
        gateDir,
        label: "fullscreen-immediate",
        presentMode: "immediate",
        fullscreen: true,
      }),
    );
    if (options.includeFifoTear) {
      tearing.push(
        await runTearCase({
          ctx: options,
          gateDir,
          label: "windowed-fifo",
          presentMode: "fifo",
          fullscreen: false,
        }),
      );
      tearing.push(
        await runTearCase({
          ctx: options,
          gateDir,
          label: "fullscreen-fifo",
          presentMode: "fifo",
          fullscreen: true,
        }),
      );
    }
  }
  const inertialScroll = wanted.has("scroll")
    ? await runInertialScroll(options, gateDir)
    : undefined;

  const allQuiets = [
    ...(windowResize ? [windowResize.quiet] : []),
    ...(dividerDrag ? [dividerDrag.quiet] : []),
    ...tearing.map((t) => t.quiet),
    ...(inertialScroll ? [inertialScroll.quiet] : []),
  ];
  const quiet = mergeQuietMetadata(allQuiets, "strict");
  const evaluation = evaluateGate8({
    ...(windowResize !== undefined && { windowResize }),
    ...(dividerDrag !== undefined && { dividerDrag }),
    tearing,
    ...(inertialScroll !== undefined && { inertialScroll }),
    quiet,
  });

  const result: Gate8Result = {
    gate: "gate8",
    verdict: evaluation.verdict,
    reasons: evaluation.reasons,
    ...(windowResize !== undefined && { windowResize }),
    ...(dividerDrag !== undefined && { dividerDrag }),
    tearing,
    ...(inertialScroll !== undefined && { inertialScroll }),
    quiet,
  };
  writeFileSync(join(options.outDir, "gate8.json"), `${JSON.stringify(result, null, 2)}\n`);
  return result;
}

// Gate 9a: QuickJS / shell stall check during continuous sigo.divider drags and rapid tab switching.
import { mkdirSync } from "node:fs";
import { join } from "node:path";

import { twoPaneDividerDragPoints } from "../lib/geometry.ts";
import { percentileRank } from "../lib/metrics-parse.ts";
import { readCaptureManifest, runDriver, spawnDriverCapture } from "../lib/native-driver.ts";
import {
  BENCH_ROOT,
  launchPackagedNshApp,
  startProductPathStack,
  type AppBuildMode,
} from "../lib/product-env.ts";
import { startQuietSampler, waitForQuietMachine } from "../lib/quiet-guard.ts";
import { ADR0087_THRESHOLDS } from "../lib/thresholds.ts";
import type { ShellStallCheck } from "../lib/types.ts";

export interface ShellStallOptions {
  readonly appBundlePath: string;
  readonly appMode: AppBuildMode;
  readonly daemonBin?: string;
  readonly maxLoad?: number;
  readonly skipQuietWait?: boolean;
}

const ORIGIN = { x: 160, y: 100 } as const;
const WINDOW_W = 1200;
const WINDOW_H = 800;

export async function runShellStallCheck(
  options: ShellStallOptions,
  gateDir: string,
): Promise<ShellStallCheck> {
  const preRunLoadBefore = await waitForQuietMachine({
    ...(options.maxLoad !== undefined && { maxLoad: options.maxLoad }),
    ...(options.skipQuietWait !== undefined && { skipWait: options.skipQuietWait }),
  });

  const dir = join(gateDir, "shell-stall");
  const framesDir = join(dir, "frames");
  mkdirSync(framesDir, { recursive: true });
  const stack = await startProductPathStack({
    ...(options.daemonBin !== undefined && { daemonBin: options.daemonBin }),
    logDir: dir,
  });

  try {
    const script = join(BENCH_ROOT, "helpers/steady-agent.py");
    const t0 = await stack.spawnCommand("g9-stall-0", ["python3", script, "0", "45", "4.0"]);
    const t1 = await stack.spawnCommand("g9-stall-1", ["python3", script, "1", "45", "4.0"]);
    const t2 = await stack.spawnCommand("g9-stall-2", ["python3", script, "2", "45", "4.0"]);

    await stack.seedLayout([
      {
        id: "g9-stall",
        name: "StallCheck",
        folder: "",
        tabs: [
          {
            id: "tab-0",
            name: "Split",
            root: {
              id: "split-row-0",
              type: "row",
              children: [
                { id: "pane-0", type: "block", content: { terminal: t0 } },
                { id: "pane-1", type: "block", content: { terminal: t1 } },
              ],
            },
          },
          {
            id: "tab-1",
            name: "Single",
            root: { id: "pane-2", type: "block", content: { terminal: t2 } },
          },
        ],
      },
    ]);

    const app = await launchPackagedNshApp({
      stack,
      appBundlePath: options.appBundlePath,
      mode: options.appMode,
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
      await new Promise((r) => setTimeout(r, 1_000));

      const quietSampler = startQuietSampler({
        roles: { appPids: [app.pid], daemonPids: [stack.daemonPid], corePids: [stack.corePid] },
        ruleMode: "strict",
        initialLoadBefore: preRunLoadBefore,
      });

      const drag = twoPaneDividerDragPoints(
        ORIGIN,
        { windowWidth: WINDOW_W, windowHeight: WINDOW_H, sidebarCollapsed, hasLayoutTree: true },
        -220,
      );
      const capture = spawnDriverCapture({
        pid: app.pid,
        durationMs: 2_600,
        fps: 120,
        outDir: framesDir,
        timestampsOnly: true,
      });
      await new Promise((r) => setTimeout(r, 200));
      runDriver([
        "drag-divider",
        String(drag.start.x),
        String(drag.start.y),
        String(drag.target.x),
        String(drag.target.y),
        "90",
        "8",
      ]);
      await new Promise<void>((resolveExit, rejectExit) => {
        capture.once("error", rejectExit);
        capture.once("close", (code) =>
          code === 0 ? resolveExit() : rejectExit(new Error(`capture exited ${String(code)}`)),
        );
      });

      const manifest = readCaptureManifest(framesDir);
      const tabLatenciesMs: number[] = [];
      if (app.client) {
        for (let i = 0; i < 20; i += 1) {
          const targetTab = i % 2 === 0 ? "tab-1" : "tab-0";
          const start = performance.now();
          await app.client.layoutDispatchIntent({ type: "selectTab", tabId: targetTab });
          tabLatenciesMs.push(performance.now() - start);
        }
      }
      const quiet = await quietSampler.stop();

      const gaps = manifest.frame_gaps_ms;
      const dividerGapP95 = Math.round(percentileRank(gaps, 0.95) * 100) / 100;
      const dividerGapMax = Math.round(percentileRank(gaps, 1.0) * 100) / 100;
      const tabP50 = Math.round(percentileRank(tabLatenciesMs, 0.5) * 100) / 100;
      const tabP95 = Math.round(percentileRank(tabLatenciesMs, 0.95) * 100) / 100;
      const tabMax = Math.round(percentileRank(tabLatenciesMs, 1.0) * 100) / 100;
      const stallsOverOneFrame =
        gaps.filter((g) => g > ADR0087_THRESHOLDS.oneFrameStall120HzMs).length +
        tabLatenciesMs.filter((t) => t > ADR0087_THRESHOLDS.oneFrameStall120HzMs).length;

      return {
        dividerDragFrameGapP95Ms: dividerGapP95,
        dividerDragFrameGapMaxMs: dividerGapMax,
        tabSwitchLatencyP50Ms: tabP50,
        tabSwitchLatencyP95Ms: tabP95,
        tabSwitchLatencyMaxMs: tabMax,
        stallsOverOneFrame,
        quiet,
      };
    } finally {
      await app.close();
    }
  } finally {
    await stack.stop();
  }
}

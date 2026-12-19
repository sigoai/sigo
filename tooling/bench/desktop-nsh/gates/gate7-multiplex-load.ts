// Gate 7: 12-pane multiplex load (11 flooding panes + 12th interactive pane) on the real product path
// (`herdr-core -> Host daemon -> daemon.sock -> Sigo.app`), covering both 11x 60 FPS `htop` and
// 11x `mixed` (`4x cat 50MB + 4x seq 2M + 3x htop`) with per-process CPU isolation (ADR-0087, SIGO-1066).
import { spawn } from "node:child_process";
import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";

import { analyzeRun } from "../../key-to-pixel/report.ts";
import { parseRunFile } from "../../key-to-pixel/run-file.ts";
import { formatRoiArg, gridPaneRoi, screenCenterOf } from "../lib/geometry.ts";
import { percentileRank } from "../lib/metrics-parse.ts";
import { runDriver } from "../lib/native-driver.ts";
import { startPanePresentPoller } from "../lib/pane-poller.ts";
import {
  BENCH_ROOT,
  buildGridSpaceSeed,
  ensureCjkPayloadFile,
  launchPackagedNshApp,
  REPO_ROOT,
  startProductPathStack,
  type AppBuildMode,
} from "../lib/product-env.ts";
import { mergeQuietMetadata, startQuietSampler, waitForQuietMachine } from "../lib/quiet-guard.ts";
import { ADR0087_THRESHOLDS, evaluateGate7 } from "../lib/thresholds.ts";
import type { Gate7Result, Gate7ScenarioResult, LatencyStats } from "../lib/types.ts";

export interface Gate7Options {
  readonly outDir: string;
  readonly appBundlePath: string;
  readonly appMode: AppBuildMode;
  readonly daemonBin?: string;
  readonly workloads?: readonly ("htop" | "mixed")[];
  readonly samples?: number;
  readonly warmup?: number;
  readonly ghosttyIdleP50Ms?: number;
  readonly maxLoad?: number;
  readonly skipQuietWait?: boolean;
}

const WINDOW_ORIGIN = { x: 160, y: 100 } as const;
const WINDOW_W = 1200;
const WINDOW_H = 800;

function runKeyToPixelCli(args: readonly string[]): Promise<number> {
  return new Promise((resolveExit, rejectExit) => {
    const child = spawn(
      process.execPath,
      [join(REPO_ROOT, "tooling/bench/key-to-pixel/cli.ts"), "run", ...args],
      { cwd: REPO_ROOT, stdio: ["ignore", "inherit", "inherit"] },
    );
    child.once("error", rejectExit);
    child.once("close", (code) => resolveExit(code ?? 1));
  });
}

function summarizeKeyToPixelFile(filePath: string): LatencyStats {
  const analysis = analyzeRun(parseRunFile(readFileSync(filePath, "utf8")), {
    minChangedPixels: 20,
    timeoutMs: 500,
  });
  const s = analysis.summary;
  return {
    n: s?.n ?? 0,
    misses: analysis.misses,
    unstable: analysis.unstable,
    minMs: s?.min ?? 0,
    meanMs: s?.mean ?? 0,
    p50Ms: s?.p50 ?? 0,
    p95Ms: s?.p95 ?? 0,
    p99Ms: s?.p99 ?? 0,
    maxMs: s?.max ?? 0,
  };
}

function floodArgvForIndex(
  workload: "htop" | "mixed",
  index: number,
  cjkPayload: string,
): string[] {
  const kind =
    workload === "htop" ? "htop" : ((["cjk", "seq", "htop"] as const)[index % 3] ?? "cjk");
  switch (kind) {
    case "cjk":
      return ["/bin/sh", "-c", `while :; do cat '${cjkPayload}'; done`];
    case "seq":
      return ["/bin/sh", "-c", "while :; do seq 1 2000000; done"];
    case "htop":
      return ["python3", join(BENCH_ROOT, "helpers/htop-like.py"), "3600"];
  }
}

async function runSingleWorkload(
  options: Gate7Options,
  workload: "htop" | "mixed",
  cjkPayload: string,
): Promise<Gate7ScenarioResult> {
  const preRunLoadBefore = await waitForQuietMachine({
    ...(options.maxLoad !== undefined && { maxLoad: options.maxLoad }),
    ...(options.skipQuietWait !== undefined && { skipWait: options.skipQuietWait }),
  });

  const gateDir = join(options.outDir, "gate7", workload);
  mkdirSync(gateDir, { recursive: true });
  const rawFile = join(gateDir, `g7-${workload}.json`);
  const stack = await startProductPathStack({
    ...(options.daemonBin !== undefined && { daemonBin: options.daemonBin }),
    logDir: gateDir,
  });

  try {
    const addresses: string[] = [];
    for (let i = 0; i < 11; i += 1) {
      addresses.push(
        await stack.spawnCommand(`g7-${workload}-${i}`, floodArgvForIndex(workload, i, cjkPayload)),
      );
    }
    const echoAddr = await stack.spawnCleanShell(`g7-${workload}-echo-11`);
    addresses.push(echoAddr);

    await stack.seedLayout([
      buildGridSpaceSeed({
        spaceId: `g7-${workload}`,
        spaceName: `Gate7 ${workload}`,
        tabId: "tab-0",
        tabName: "Load",
        addresses,
        cols: 4,
        rows: 3,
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
        await app.client.layoutDispatchIntent({ type: "focusPane", paneId: "pane-11" });
      }

      const echoRoi = gridPaneRoi(
        {
          windowWidth: WINDOW_W,
          windowHeight: WINDOW_H,
          sidebarCollapsed,
          hasLayoutTree: true,
        },
        4,
        3,
        3,
        2,
      );

      runDriver([
        "move-resize",
        String(app.pid),
        String(WINDOW_ORIGIN.x),
        String(WINDOW_ORIGIN.y),
        String(WINDOW_W),
        String(WINDOW_H),
      ]);
      runDriver(["activate", String(app.pid)]);
      await new Promise((r) => setTimeout(r, 1_000));
      const clickPt = screenCenterOf(WINDOW_ORIGIN, echoRoi);
      runDriver(["click", String(clickPt.x), String(clickPt.y)]);
      await new Promise((r) => setTimeout(r, 600));

      const floodPaneIds = Array.from({ length: 11 }, (_, i) => `pane-${i}`);
      const startBytes = new Map<string, number>();
      const startFrames = new Map<string, number>();
      if (app.client) {
        for (const id of floodPaneIds) {
          const m = await app.client.paneMetrics(id).catch(() => undefined);
          if (m) {
            startBytes.set(id, m.outputBytes);
            startFrames.set(id, m.renderCount);
          }
        }
      }

      const metricPoller = startPanePresentPoller({
        client: app.client,
        paneIds: ["pane-11"],
        intervalMs: 200,
      });

      const quietSampler = startQuietSampler({
        roles: {
          appPids: [app.pid],
          daemonPids: [stack.daemonPid],
          corePids: [stack.corePid],
        },
        ruleMode: "flood-aware",
        initialLoadBefore: preRunLoadBefore,
      });

      const t0 = Date.now();
      const exitCode = await runKeyToPixelCli([
        "--pid",
        String(app.pid),
        "--terminal",
        `sigo-nsh-g7-${workload}`,
        "--samples",
        String(options.samples ?? 120),
        "--warmup",
        String(options.warmup ?? 5),
        "--window",
        `${WINDOW_W}x${WINDOW_H}`,
        "--roi",
        formatRoiArg(echoRoi),
        "--font",
        "JetBrains Mono 14",
        "--select-input-source",
        "com.apple.keylayout.ABC",
        "--output",
        rawFile,
      ]);
      const elapsedSec = Math.max(0.1, (Date.now() - t0) / 1000);
      const presentSamplesMs = await metricPoller.stop();
      const quiet = await quietSampler.stop();
      if (exitCode !== 0) {
        throw new Error(`Gate 7 key-to-pixel CLI failed for ${workload} (code ${exitCode}).`);
      }

      let floodOutputBytes = 0;
      let totalFloodFrames = 0;
      if (app.client) {
        for (const id of floodPaneIds) {
          const m = await app.client.paneMetrics(id).catch(() => undefined);
          if (m) {
            floodOutputBytes += Math.max(0, m.outputBytes - (startBytes.get(id) ?? 0));
            totalFloodFrames += Math.max(0, m.renderCount - (startFrames.get(id) ?? 0));
          }
        }
      }

      const backendCpu =
        (quiet.cpuBreakdown?.coreMean ?? 0) + (quiet.cpuBreakdown?.ptyChildrenMean ?? 0);
      const backendCpuIsolated =
        workload === "mixed" && backendCpu >= ADR0087_THRESHOLDS.gate7BackendCoreCpuSaturationPct;

      return {
        workload,
        floodPanes: 11,
        latency: summarizeKeyToPixelFile(rawFile),
        ...(presentSamplesMs.length > 0 && {
          clientKeyToPresentP50Ms: Math.round(percentileRank(presentSamplesMs, 0.5) * 100) / 100,
        }),
        clientRenderP95Ms: Math.round(percentileRank(presentSamplesMs, 0.95) * 100) / 100,
        floodOutputBytes,
        floodPaneFpsMean: Math.round((totalFloodFrames / (11 * elapsedSec)) * 10) / 10,
        backendCpuIsolated,
        quiet,
        rawFile,
      };
    } finally {
      await app.close();
    }
  } finally {
    await stack.stop();
  }
}

/** Run ADR-0087 Gate 7 (11-pane htop + 11-pane mixed floods with 12th interactive pane). */
export async function runGate7(options: Gate7Options): Promise<Gate7Result> {
  mkdirSync(join(options.outDir, "gate7"), { recursive: true });
  const cjkPayload = ensureCjkPayloadFile();
  const workloads = options.workloads ?? (["htop", "mixed"] as const);
  const scenarios: Gate7ScenarioResult[] = [];
  for (const wl of workloads) {
    scenarios.push(await runSingleWorkload(options, wl, cjkPayload));
  }

  const quiet = mergeQuietMetadata(
    scenarios.map((s) => s.quiet),
    "flood-aware",
  );
  const evaluation = evaluateGate7(scenarios, options.ghosttyIdleP50Ms, quiet);
  const result: Gate7Result = {
    gate: "gate7",
    verdict: evaluation.verdict,
    reasons: evaluation.reasons,
    ...(options.ghosttyIdleP50Ms !== undefined && { ghosttyIdleP50Ms: options.ghosttyIdleP50Ms }),
    scenarios,
    quiet,
  };
  writeFileSync(join(options.outDir, "gate7.json"), `${JSON.stringify(result, null, 2)}\n`);
  return result;
}

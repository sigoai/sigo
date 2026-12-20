// Gate 1: Product-path keystroke-to-photon latency at 120 Hz and 60 Hz vs Ghostty (ADR-0087, DP-088).
// Runs `tooling/bench/key-to-pixel/cli.ts` over real isolated `herdr-core -> Host daemon -> daemon.sock -> Sigo.app`
// and compares against Ghostty `hc attach` on the same isolated core.
import { execFileSync, spawn } from "node:child_process";
import { chmodSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";

import { analyzeRun } from "../../key-to-pixel/report.ts";
import { parseRunFile } from "../../key-to-pixel/run-file.ts";
import { formatRoiArg, gridPaneRoi, screenCenterOf } from "../lib/geometry.ts";
import { runDriver } from "../lib/native-driver.ts";
import {
  buildGridSpaceSeed,
  launchPackagedNshApp,
  REPO_ROOT,
  startProductPathStack,
  type AppBuildMode,
} from "../lib/product-env.ts";
import { mergeQuietMetadata, startQuietSampler, waitForQuietMachine } from "../lib/quiet-guard.ts";
import type { ConnectedDisplayInfo } from "../lib/shared/display-schema.ts";
import { evaluateGate1 } from "../lib/thresholds.ts";
import type { Gate1Result, Gate1TargetRun, LatencyStats } from "../lib/types.ts";

export interface Gate1Options {
  readonly outDir: string;
  readonly appBundlePath: string;
  readonly appMode: AppBuildMode;
  readonly daemonBin?: string;
  readonly displays: readonly ConnectedDisplayInfo[];
  readonly samples?: number;
  readonly warmup?: number;
  readonly dp088?: boolean;
  readonly includeFifo?: boolean;
  readonly includeGhostty?: boolean;
  readonly maxLoad?: number;
  readonly skipQuietWait?: boolean;
}

const WINDOW_W = 1200;
const WINDOW_H = 800;

function pickDisplayOrigin(display: ConnectedDisplayInfo): {
  readonly x: number;
  readonly y: number;
} {
  return {
    x: display.x + Math.max(24, Math.floor((display.width - WINDOW_W) / 2)),
    y: display.y + Math.max(48, Math.floor((display.height - WINDOW_H) / 2)),
  };
}

function runKeyToPixelCli(args: readonly string[]): Promise<number> {
  return new Promise((resolveExit, rejectExit) => {
    const child = spawn(
      process.execPath,
      [join(REPO_ROOT, "tooling/bench/key-to-pixel/cli.ts"), "run", ...args],
      {
        cwd: REPO_ROOT,
        stdio: ["ignore", "inherit", "inherit"],
      },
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

function launchGhosttyAttach(
  stackRoot: string,
  hcBin: string,
  hcSocket: string,
  addr: string,
): number {
  const wrapper = join(stackRoot, "ghostty-attach.sh");
  writeFileSync(
    wrapper,
    [
      "#!/usr/bin/env bash",
      `exec env HOME="${stackRoot}" PATH="${process.env.PATH ?? "/usr/bin:/bin"}" XDG_RUNTIME_DIR="${stackRoot}" HC_SOCKET="${hcSocket}" "${hcBin}" attach "${addr}"`,
      "",
    ].join("\n"),
    "utf8",
  );
  chmodSync(wrapper, 0o755);
  execFileSync(
    "open",
    [
      "-na",
      "Ghostty",
      "--args",
      "--config-default-files=false",
      "--font-family=Menlo",
      "--font-size=14",
      "--cursor-style-blink=false",
      "--window-save-state=never",
      `--command=${wrapper}`,
    ],
    { stdio: "ignore" },
  );
  execFileSync("sleep", ["3"]);
  const pidText = execFileSync("pgrep", ["-n", "-x", "ghostty"], { encoding: "utf8" }).trim();
  const pid = Number(pidText);
  if (!Number.isInteger(pid) || pid <= 0) {
    throw new Error(`Failed to resolve Ghostty PID after launch (got "${pidText}").`);
  }
  return pid;
}

async function runSingleTarget(params: {
  readonly options: Gate1Options;
  readonly display: ConnectedDisplayInfo;
  readonly target: Gate1TargetRun["target"];
  readonly samples: number;
  readonly warmup: number;
  readonly dp088: boolean;
}): Promise<Gate1TargetRun> {
  const { options, display, target, samples, warmup, dp088 } = params;
  await waitForQuietMachine({
    ...(options.maxLoad !== undefined && { maxLoad: options.maxLoad }),
    ...(options.skipQuietWait !== undefined && { skipWait: options.skipQuietWait }),
  });

  const gateDir = join(options.outDir, "gate1");
  mkdirSync(gateDir, { recursive: true });
  const tag = `${target}-${display.refreshHz}hz${dp088 ? "-dp088" : ""}`;
  const rawFile = join(gateDir, `${tag}.json`);
  const origin = pickDisplayOrigin(display);

  const stack = await startProductPathStack({
    ...(options.daemonBin !== undefined && { daemonBin: options.daemonBin }),
    logDir: join(gateDir, `${tag}-logs`),
  });
  let appClose: (() => Promise<void>) | undefined;
  let targetPid = 0;

  try {
    const echoAddr = await stack.spawnCleanShell(`g1-${tag}`);
    await stack.seedLayout([
      buildGridSpaceSeed({
        spaceId: "bench-g1",
        spaceName: "Gate1",
        tabId: "tab-g1",
        tabName: "Echo",
        addresses: [echoAddr],
        cols: 1,
        rows: 1,
      }),
    ]);

    let roiArg: string;
    let fontLabel: string;
    if (target === "ghostty") {
      targetPid = launchGhosttyAttach(stack.root, stack.core.hc, stack.core.socketPath, echoAddr);
      appClose = async () => {
        try {
          process.kill(targetPid, "SIGTERM");
        } catch {
          // Ghostty may have already exited.
        }
      };
      roiArg = "8,36,1180,748";
      fontLabel = "Menlo 14";
    } else {
      const presentMode = target === "nsh-fifo" ? "fifo" : "immediate";
      const app = await launchPackagedNshApp({
        stack,
        appBundlePath: options.appBundlePath,
        mode: options.appMode,
        env: { SIGO_PRESENT_MODE: presentMode },
      });
      targetPid = app.pid;
      appClose = () => app.close();

      let sidebarCollapsed = false;
      if (app.client) {
        const snap = await app.client.layoutDispatchIntent({ type: "toggleSidebar" });
        sidebarCollapsed = snap.sidebarCollapsed;
        await app.client.layoutDispatchIntent({ type: "focusPane", paneId: "pane-0" });
      }
      const roi = gridPaneRoi(
        {
          windowWidth: WINDOW_W,
          windowHeight: WINDOW_H,
          sidebarCollapsed,
          hasLayoutTree: true,
        },
        1,
        1,
        0,
        0,
      );
      roiArg = formatRoiArg(roi);
      fontLabel = "JetBrains Mono 14";

      runDriver([
        "move-resize",
        String(targetPid),
        String(origin.x),
        String(origin.y),
        String(WINDOW_W),
        String(WINDOW_H),
      ]);
      runDriver(["activate", String(targetPid)]);
      await new Promise((r) => setTimeout(r, 800));
      const clickPt = screenCenterOf(origin, roi);
      runDriver(["click", String(clickPt.x), String(clickPt.y)]);
      await new Promise((r) => setTimeout(r, 600));
    }

    if (target === "ghostty") {
      runDriver([
        "move-resize",
        String(targetPid),
        String(origin.x),
        String(origin.y),
        String(WINDOW_W),
        String(WINDOW_H),
      ]);
      runDriver(["activate", String(targetPid)]);
      await new Promise((r) => setTimeout(r, 1_000));
    }

    const quietSampler = startQuietSampler({
      roles: {
        appPids: [targetPid],
        daemonPids: [stack.daemonPid],
        corePids: [stack.corePid],
      },
      ruleMode: "strict",
      ...(options.maxLoad !== undefined && {
        options: { maxLoadBefore: options.maxLoad, maxLoadDuring: options.maxLoad },
      }),
    });

    const exitCode = await runKeyToPixelCli([
      "--pid",
      String(targetPid),
      "--terminal",
      `sigo-bench-${target}`,
      "--samples",
      String(samples),
      "--warmup",
      String(warmup),
      "--window",
      `${WINDOW_W}x${WINDOW_H}`,
      "--roi",
      roiArg,
      "--font",
      fontLabel,
      "--select-input-source",
      "com.apple.keylayout.ABC",
      "--output",
      rawFile,
    ]);
    const quiet = await quietSampler.stop();
    if (exitCode !== 0) {
      throw new Error(`key-to-pixel CLI failed for ${tag} with exit code ${exitCode}.`);
    }

    return {
      target,
      refreshHz: display.refreshHz,
      samplesRequested: samples,
      dp088Mode: dp088,
      latency: summarizeKeyToPixelFile(rawFile),
      quiet,
      rawFile,
    };
  } finally {
    if (appClose) await appClose().catch(() => undefined);
    await stack.stop();
  }
}

/** Run ADR-0087 Gate 1 across detected 120 Hz and 60 Hz displays (plus optional Ghostty baseline and DP-088 200-key mode). */
export async function runGate1(options: Gate1Options): Promise<Gate1Result> {
  const dp088 = options.dp088 ?? false;
  const samples = options.samples ?? (dp088 ? 200 : 120);
  const warmup = options.warmup ?? 5;
  const targets: Gate1TargetRun["target"][] = [
    "nsh-immediate",
    ...(options.includeFifo ? (["nsh-fifo"] as const) : []),
    ...(options.includeGhostty !== false ? (["ghostty"] as const) : []),
  ];

  // Deduplicate displays by refresh rate tier (prefer highest-res 120 Hz and 60 Hz display).
  const selectedDisplays: ConnectedDisplayInfo[] = [];
  const d120 = options.displays.find((d) => d.refreshHz >= 119);
  const d60 = options.displays.find((d) => d.refreshHz >= 55 && d.refreshHz <= 65);
  if (d120) selectedDisplays.push(d120);
  if (d60) selectedDisplays.push(d60);
  if (selectedDisplays.length === 0 && options.displays[0]) {
    selectedDisplays.push(options.displays[0]);
  }

  const runs: Gate1TargetRun[] = [];
  for (const display of selectedDisplays) {
    for (const target of targets) {
      runs.push(await runSingleTarget({ options, display, target, samples, warmup, dp088 }));
    }
  }

  const quiet = mergeQuietMetadata(
    runs.map((r) => r.quiet),
    "strict",
  );
  const evaluation = evaluateGate1(runs, quiet);
  const result: Gate1Result = {
    gate: "gate1",
    verdict: evaluation.verdict,
    reasons: evaluation.reasons,
    runs,
    quiet,
  };
  writeFileSync(join(options.outDir, "gate1.json"), `${JSON.stringify(result, null, 2)}\n`);
  return result;
}

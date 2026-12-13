// Ghostty side of the same-machine comparison: single-pane key-to-pixel and throughput, then 4+1 multi-pane.
import { join } from "node:path";

import type { IsolatedCoreContext } from "../bench-env.ts";
import { runHc } from "../bench-env.ts";
import { launchIsolatedGhostty, setupGhosttyFiveSplits } from "./ghostty.ts";
import type { PayloadManifest } from "./manifest.ts";
import { runAsync, sh } from "./process.ts";
import { runK2pWithCpu } from "./stages.ts";

export interface GhosttySuiteParams {
  readonly ctx: IsolatedCoreContext;
  readonly root: string;
  readonly pos120: { readonly x: number; readonly y: number };
  readonly pos60: { readonly x: number; readonly y: number };
  readonly k2pDir: string;
  readonly tpDir: string;
  readonly cpuDir: string;
  readonly shotDir: string;
  readonly manifest: PayloadManifest;
  readonly samples: number;
  readonly runs: number;
  readonly doK2p: boolean;
  readonly doThroughput: boolean;
  readonly doMultipane: boolean;
  readonly floodAddrs: readonly string[];
  readonly attachMain: string;
  readonly attachCleanShell: string;
  readonly attachFloods: readonly string[];
}

function terminate(pid: number): void {
  try {
    process.kill(pid, "SIGTERM");
  } catch {
    // Already exited.
  }
}

export async function runGhosttySuite(params: GhosttySuiteParams): Promise<void> {
  const { ctx, pos120, pos60, manifest, samples, runs } = params;
  let singlePid: number | undefined;
  let multiPid: number | undefined;
  try {
    if (params.doK2p || params.doThroughput) {
      console.error("\n=== Ghostty 1.4.0（单窗格）===");
      singlePid = await launchIsolatedGhostty(params.attachMain);
      // Ghostty titlebar is ~28pt and the first prompt line is at y ~= 32..50pt; starting from y=30 captures row 0 completely while excluding the titlebar and rounded corners.
      const ghosttySingleRoi = "16,30,1168,750";

      if (params.doK2p) {
        sh(process.execPath, [
          "tooling/bench/terminal-compare/throughput.ts",
          "move",
          "--pid",
          String(singlePid),
          "--move-to",
          `${pos120.x},${pos120.y}`,
          "--window",
          "1200x800",
        ]);
        await runK2pWithCpu({
          terminal: "ghostty",
          pid: singlePid,
          roi: ghosttySingleRoi,
          samples,
          outputJson: join(params.k2pDir, "ghostty-120hz.json"),
          cpuJson: join(params.cpuDir, "ghostty-k2p-120hz.json"),
        });

        sh(process.execPath, [
          "tooling/bench/terminal-compare/throughput.ts",
          "move",
          "--pid",
          String(singlePid),
          "--move-to",
          `${pos60.x},${pos60.y}`,
          "--window",
          "1200x800",
        ]);
        await runK2pWithCpu({
          terminal: "ghostty",
          pid: singlePid,
          roi: ghosttySingleRoi,
          samples,
          outputJson: join(params.k2pDir, "ghostty-60hz.json"),
          cpuJson: join(params.cpuDir, "ghostty-k2p-60hz.json"),
        });
      }

      if (params.doThroughput) {
        await runAsync(process.execPath, [
          "tooling/bench/terminal-compare/throughput.ts",
          "run",
          "--terminal",
          "ghostty",
          "--pid",
          String(singlePid),
          "--payload",
          "seq",
          "--payload-bytes",
          String(manifest.seq.bytes),
          "--pty-log",
          manifest.ptyLog,
          "--command",
          `sh ${manifest.seq.script}`,
          "--runs",
          String(runs),
          "--move-to",
          `${pos120.x},${pos120.y}`,
          "--roi",
          ghosttySingleRoi,
          "--output",
          join(params.tpDir, "ghostty-seq.json"),
        ]);

        await runAsync(process.execPath, [
          "tooling/bench/terminal-compare/throughput.ts",
          "run",
          "--terminal",
          "ghostty",
          "--pid",
          String(singlePid),
          "--payload",
          "cjk",
          "--payload-bytes",
          String(manifest.cjk.bytes),
          "--pty-log",
          manifest.ptyLog,
          "--command",
          `sh ${manifest.cjk.script}`,
          "--runs",
          String(runs),
          "--move-to",
          `${pos120.x},${pos120.y}`,
          "--roi",
          ghosttySingleRoi,
          "--output",
          join(params.tpDir, "ghostty-cjk.json"),
        ]);
      }

      terminate(singlePid);
      singlePid = undefined;
      await new Promise((r) => setTimeout(r, 800));
    }

    if (params.doMultipane) {
      console.error("\n=== Ghostty 1.4.0（4+1 多窗格 60Hz）===");
      multiPid = await launchIsolatedGhostty(params.attachCleanShell);
      sh(process.execPath, [
        "tooling/bench/terminal-compare/throughput.ts",
        "move",
        "--pid",
        String(multiPid),
        "--move-to",
        `${pos60.x},${pos60.y}`,
        "--window",
        "1200x800",
      ]);
      await setupGhosttyFiveSplits(multiPid, params.attachMain, params.attachFloods);
      // Start loop payloads on the 4 flooding terminals uniformly via Node hc send (matching Sigo).
      for (const addr of params.floodAddrs) {
        runHc(ctx, ["send", addr, `sh ${manifest.loop.script}\r`]);
      }
      await new Promise((r) => setTimeout(r, 1500));
      sh("screencapture", [
        "-x",
        "-R",
        `${pos60.x},${pos60.y},1200,800`,
        join(params.shotDir, "ghostty-multipane.png"),
      ]);

      await runK2pWithCpu({
        terminal: "ghostty-multipane",
        pid: multiPid,
        samples,
        roi: "20,450,1160,320",
        outputJson: join(params.k2pDir, "ghostty-multipane-60hz.json"),
        cpuJson: join(params.cpuDir, "ghostty-multipane-60hz.json"),
      });

      for (const addr of params.floodAddrs) {
        runHc(ctx, ["send", addr, "\x03"]);
      }
      terminate(multiPid);
      multiPid = undefined;
      await new Promise((r) => setTimeout(r, 800));
    }
  } finally {
    if (singlePid !== undefined) terminate(singlePid);
    if (multiPid !== undefined) terminate(multiPid);
  }
}

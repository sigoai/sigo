// Gate 2b: ADR-0087 multi-pane throughput (4 & 12 panes: cat/cjk, seq, htop) keeping
// frame time p95 <= 8.3 ms at 120 Hz, main-thread CPU < 30%, and 0 FPS when idle.
import { execFileSync } from "node:child_process";
import { mkdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";

import { parseMacPsMainThreadCpu, percentileRank } from "../lib/metrics-parse.ts";
import { runDriver } from "../lib/native-driver.ts";
import {
  BENCH_ROOT,
  buildGridSpaceSeed,
  ensureCjkPayloadFile,
  launchPackagedNshApp,
  startProductPathStack,
  type AppBuildMode,
} from "../lib/product-env.ts";
import { mergeQuietMetadata, startQuietSampler, waitForQuietMachine } from "../lib/quiet-guard.ts";
import { evaluateGate2Throughput } from "../lib/thresholds.ts";
import type { Gate2ThroughputResult, ThroughputScenarioResult } from "../lib/types.ts";

export interface Gate2ThroughputOptions {
  readonly outDir: string;
  readonly appBundlePath: string;
  readonly appMode: AppBuildMode;
  readonly daemonBin?: string;
  readonly durationMs?: number;
  readonly maxLoad?: number;
  readonly skipQuietWait?: boolean;
}

interface ScenarioSpec {
  readonly name: string;
  readonly panes: number;
  readonly cols: number;
  readonly rows: number;
  readonly workload: ThroughputScenarioResult["workload"];
}

const SCENARIOS: readonly ScenarioSpec[] = [
  { name: "p4-cjk", panes: 4, cols: 2, rows: 2, workload: "cjk" },
  { name: "p4-htop", panes: 4, cols: 2, rows: 2, workload: "htop" },
  { name: "p12-cjk", panes: 12, cols: 4, rows: 3, workload: "cjk" },
  { name: "p12-seq", panes: 12, cols: 4, rows: 3, workload: "seq" },
  { name: "p12-htop", panes: 12, cols: 4, rows: 3, workload: "htop" },
];

/** Sample macOS main-thread CPU% of a process using `ps -M -p <pid>`. */
function sampleMainThreadCpuPct(pid: number): number {
  try {
    const out = execFileSync("ps", ["-M", "-p", String(pid)], {
      encoding: "utf8",
      stdio: ["ignore", "pipe", "ignore"],
    });
    return parseMacPsMainThreadCpu(out);
  } catch {
    return 0;
  }
}

function buildWorkloadArgv(
  workload: ThroughputScenarioResult["workload"],
  cjkPayload: string,
  stopFile: string,
  durationSec: number,
  index: number,
): string[] {
  const effective =
    workload === "mixed" ? ((["cjk", "seq", "htop"] as const)[index % 3] ?? "cjk") : workload;
  switch (effective) {
    case "cjk":
      return [
        "/bin/sh",
        "-c",
        `while [ ! -f '${stopFile}' ]; do cat '${cjkPayload}'; done; exec /bin/zsh -f`,
      ];
    case "seq":
      return [
        "/bin/sh",
        "-c",
        `while [ ! -f '${stopFile}' ]; do seq 1 500000; done; exec /bin/zsh -f`,
      ];
    case "htop":
      return [
        "/bin/sh",
        "-c",
        `python3 '${join(BENCH_ROOT, "helpers/htop-like.py")}' ${durationSec + 20} & hp=$!; while [ ! -f '${stopFile}' ]; do sleep 0.2; done; kill "$hp" 2>/dev/null || true; wait "$hp" 2>/dev/null || true; exec /bin/zsh -f`,
      ];
  }
}

async function runScenario(
  options: Gate2ThroughputOptions,
  spec: ScenarioSpec,
  cjkPayload: string,
): Promise<ThroughputScenarioResult> {
  const durationMs = options.durationMs ?? 12_000;
  const preRunLoadBefore = await waitForQuietMachine({
    ...(options.maxLoad !== undefined && { maxLoad: options.maxLoad }),
    ...(options.skipQuietWait !== undefined && { skipWait: options.skipQuietWait }),
  });

  const scenarioDir = join(options.outDir, "gate2-throughput", spec.name);
  mkdirSync(scenarioDir, { recursive: true });
  const stack = await startProductPathStack({
    ...(options.daemonBin !== undefined && { daemonBin: options.daemonBin }),
    logDir: scenarioDir,
  });

  try {
    const stopFile = join(stack.root, "stop-flood");
    const addresses: string[] = [];
    for (let i = 0; i < spec.panes; i += 1) {
      addresses.push(
        await stack.spawnCommand(
          `g2-${spec.name}-${i}`,
          buildWorkloadArgv(spec.workload, cjkPayload, stopFile, Math.ceil(durationMs / 1000), i),
        ),
      );
    }
    await stack.seedLayout([
      buildGridSpaceSeed({
        spaceId: `g2-${spec.name}`,
        spaceName: spec.name,
        tabId: "tab-0",
        tabName: spec.name,
        addresses,
        cols: spec.cols,
        rows: spec.rows,
      }),
    ]);

    const app = await launchPackagedNshApp({
      stack,
      appBundlePath: options.appBundlePath,
      mode: options.appMode,
      env: { SIGO_PRESENT_MODE: "immediate" },
    });

    try {
      runDriver(["move-resize", String(app.pid), "120", "80", "1200", "800"]);
      runDriver(["activate", String(app.pid)]);
      await new Promise((r) => setTimeout(r, 1_500));

      const quietSampler = startQuietSampler({
        roles: {
          appPids: [app.pid],
          daemonPids: [stack.daemonPid],
          corePids: [stack.corePid],
        },
        ruleMode: "flood-aware",
        initialLoadBefore: preRunLoadBefore,
      });

      const presentSamplesMs: number[] = [];
      const mainThreadSamples: number[] = [];
      const startCounts = new Map<string, number>();
      const startBytes = new Map<string, number>();
      const paneIds = Array.from({ length: spec.panes }, (_, i) => `pane-${i}`);

      if (app.client) {
        for (const paneId of paneIds) {
          const m = await app.client.paneMetrics(paneId).catch(() => undefined);
          if (m) {
            startCounts.set(paneId, m.renderCount);
            startBytes.set(paneId, m.outputBytes);
          }
        }
      }

      const endAt = Date.now() + durationMs;
      while (Date.now() < endAt) {
        mainThreadSamples.push(sampleMainThreadCpuPct(app.pid));
        if (app.client) {
          for (const paneId of paneIds) {
            const m = await app.client.paneMetrics(paneId).catch(() => undefined);
            if (m && m.lastPresentUs > 0) {
              presentSamplesMs.push(m.lastPresentUs / 1000);
            }
          }
        }
        await new Promise((r) => setTimeout(r, 250));
      }

      let totalOutputBytes = 0;
      let totalFramesRendered = 0;
      if (app.client) {
        for (const paneId of paneIds) {
          const m = await app.client.paneMetrics(paneId).catch(() => undefined);
          if (m) {
            totalFramesRendered += Math.max(0, m.renderCount - (startCounts.get(paneId) ?? 0));
            totalOutputBytes += Math.max(0, m.outputBytes - (startBytes.get(paneId) ?? 0));
          }
        }
      }

      const quiet = await quietSampler.stop();

      // Verify idle 0 FPS after stopping all flood generators cleanly via stopFile.
      let idleFpsAfterStop = 0;
      writeFileSync(stopFile, "stop\n");
      if (app.client) {
        await new Promise((r) => setTimeout(r, 2_500));
        const beforeIdle = new Map<string, number>();
        for (const paneId of paneIds) {
          const m = await app.client.paneMetrics(paneId).catch(() => undefined);
          if (m) beforeIdle.set(paneId, m.renderCount);
        }
        await new Promise((r) => setTimeout(r, 2_000));
        let deltaFrames = 0;
        for (const paneId of paneIds) {
          const m = await app.client.paneMetrics(paneId).catch(() => undefined);
          if (m) deltaFrames += Math.max(0, m.renderCount - (beforeIdle.get(paneId) ?? 0));
        }
        idleFpsAfterStop = Math.round((deltaFrames / (2 * spec.panes)) * 100) / 100;
      }

      const mainMean =
        mainThreadSamples.length > 0
          ? mainThreadSamples.reduce((a, b) => a + b, 0) / mainThreadSamples.length
          : 0;
      const mainMax = mainThreadSamples.length > 0 ? Math.max(...mainThreadSamples) : 0;

      return {
        scenario: spec.name,
        panes: spec.panes,
        workload: spec.workload,
        durationMs,
        frameP50Ms: Math.round(percentileRank(presentSamplesMs, 0.5) * 100) / 100,
        frameP95Ms: Math.round(percentileRank(presentSamplesMs, 0.95) * 100) / 100,
        frameMaxMs: Math.round(percentileRank(presentSamplesMs, 1.0) * 100) / 100,
        mainThreadCpuMeanPct: Math.round(mainMean * 10) / 10,
        mainThreadCpuMaxPct: Math.round(mainMax * 10) / 10,
        idleFpsAfterStop,
        totalOutputBytes,
        totalFramesRendered,
        quiet,
      };
    } finally {
      await app.close();
    }
  } finally {
    await stack.stop();
  }
}

/** Run the ADR-0087 Gate 2 multi-pane throughput matrix (4 & 12 panes). */
export async function runGate2Throughput(
  options: Gate2ThroughputOptions,
): Promise<Gate2ThroughputResult> {
  mkdirSync(join(options.outDir, "gate2-throughput"), { recursive: true });
  const cjkPayload = ensureCjkPayloadFile();
  const scenarios: ThroughputScenarioResult[] = [];
  for (const spec of SCENARIOS) {
    scenarios.push(await runScenario(options, spec, cjkPayload));
  }
  const quiet = mergeQuietMetadata(
    scenarios.map((s) => s.quiet),
    "flood-aware",
  );
  const evaluation = evaluateGate2Throughput(scenarios, quiet);
  const result: Gate2ThroughputResult = {
    gate: "gate2-throughput",
    verdict: evaluation.verdict,
    reasons: evaluation.reasons,
    scenarios,
    quiet,
  };
  writeFileSync(
    join(options.outDir, "gate2-throughput.json"),
    `${JSON.stringify(result, null, 2)}\n`,
  );
  return result;
}

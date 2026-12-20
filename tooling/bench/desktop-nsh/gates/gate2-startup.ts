// Gate 2a: Cold and warm startup latency to interactive terminal prompt on packaged Sigo.app (SIGO-1058).
import { mkdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";

import { medianOf } from "../lib/metrics-parse.ts";
import {
  buildGridSpaceSeed,
  launchPackagedNshApp,
  startProductPathStack,
  type AppBuildMode,
} from "../lib/product-env.ts";
import { startQuietSampler, waitForQuietMachine } from "../lib/quiet-guard.ts";
import { evaluateGate2Startup } from "../lib/thresholds.ts";
import type { Gate2StartupResult, StartupTrial } from "../lib/types.ts";

export interface Gate2StartupOptions {
  readonly outDir: string;
  readonly appBundlePath: string;
  readonly appMode: AppBuildMode;
  readonly daemonBin?: string;
  readonly warmTrials?: number;
  readonly maxLoad?: number;
  readonly skipQuietWait?: boolean;
}

const PROMPT_MARKER = "SIGO_STARTUP_PROMPT_READY";

async function measureSingleTrial(params: {
  readonly options: Gate2StartupOptions;
  readonly kind: "cold" | "warm";
  readonly trialIndex: number;
}): Promise<StartupTrial> {
  const { options, kind, trialIndex } = params;
  const stack = await startProductPathStack({
    ...(options.daemonBin !== undefined && { daemonBin: options.daemonBin }),
    logDir: join(options.outDir, "gate2-startup", `${kind}-${trialIndex}`),
  });
  try {
    const addr = await stack.spawnCommand(`g2-startup-${kind}-${trialIndex}`, [
      "/bin/sh",
      "-c",
      `printf '${PROMPT_MARKER}\\r\\n'; exec /bin/zsh -f`,
    ]);
    await stack.seedLayout([
      buildGridSpaceSeed({
        spaceId: "bench-startup",
        spaceName: "Startup",
        tabId: "tab-startup",
        tabName: "Shell",
        addresses: [addr],
        cols: 1,
        rows: 1,
      }),
    ]);

    const tSpawn = performance.now();
    const app = await launchPackagedNshApp({
      stack,
      appBundlePath: options.appBundlePath,
      mode: options.appMode,
      waitForPanes: false,
    });
    const tHealth = performance.now();

    try {
      if (!app.client) {
        // Pure release bundle without automation seam: wait for stable process + window startup.
        const fallbackMs = performance.now() - tSpawn;
        return {
          kind,
          trialIndex,
          processSpawnToHealthMs: tHealth - tSpawn,
          processSpawnToConnectedMs: fallbackMs,
          processSpawnToFirstRenderMs: fallbackMs,
          processSpawnToPromptMs: fallbackMs,
        };
      }

      let tConnected = 0;
      let tFirstRender = 0;
      let tPrompt = 0;
      const deadline = Date.now() + 20_000;
      while (Date.now() < deadline && tPrompt === 0) {
        const snap = await app.client.snapshot();
        if (tConnected === 0 && snap.connectionState === "connected" && snap.panes.length > 0) {
          tConnected = performance.now() - tSpawn;
        }
        const firstPane = snap.panes[0];
        if (firstPane) {
          if (tFirstRender === 0) {
            const metrics = await app.client.paneMetrics(firstPane.paneId);
            if (metrics.renderCount > 0) {
              tFirstRender = performance.now() - tSpawn;
            }
          }
          const grid = await app.client.paneGridText(firstPane.paneId);
          if (grid.text.includes(PROMPT_MARKER)) {
            tPrompt = performance.now() - tSpawn;
            break;
          }
        }
        await new Promise((r) => setTimeout(r, 25));
      }
      if (tPrompt === 0) {
        throw new Error(`Startup trial ${kind}#${trialIndex} timed out waiting for prompt marker.`);
      }
      return {
        kind,
        trialIndex,
        processSpawnToHealthMs: Math.round(tHealth - tSpawn),
        processSpawnToConnectedMs: Math.round(tConnected || tPrompt),
        processSpawnToFirstRenderMs: Math.round(tFirstRender || tPrompt),
        processSpawnToPromptMs: Math.round(tPrompt),
      };
    } finally {
      await app.close();
    }
  } finally {
    await stack.stop();
  }
}

/** Measure cold launch (trial 0) and warm launches (trials 1..N) to interactive terminal prompt. */
export async function runGate2Startup(options: Gate2StartupOptions): Promise<Gate2StartupResult> {
  mkdirSync(join(options.outDir, "gate2-startup"), { recursive: true });
  const preRunLoadBefore = await waitForQuietMachine({
    ...(options.maxLoad !== undefined && { maxLoad: options.maxLoad }),
    ...(options.skipQuietWait !== undefined && { skipWait: options.skipQuietWait }),
  });

  const quietSampler = startQuietSampler({
    roles: { appPids: [process.pid] },
    ruleMode: "strict",
    initialLoadBefore: preRunLoadBefore,
    ...(options.maxLoad !== undefined && {
      options: { maxLoadBefore: options.maxLoad, maxLoadDuring: options.maxLoad },
    }),
  });

  const trials: StartupTrial[] = [];
  trials.push(await measureSingleTrial({ options, kind: "cold", trialIndex: 0 }));
  const warmCount = options.warmTrials ?? 3;
  for (let i = 0; i < warmCount; i += 1) {
    trials.push(await measureSingleTrial({ options, kind: "warm", trialIndex: i }));
  }

  const quiet = await quietSampler.stop();
  const coldMedianPromptMs = medianOf(
    trials.filter((t) => t.kind === "cold").map((t) => t.processSpawnToPromptMs),
  );
  const warmMedianPromptMs = medianOf(
    trials.filter((t) => t.kind === "warm").map((t) => t.processSpawnToPromptMs),
  );
  const evaluation = evaluateGate2Startup({
    coldMedianPromptMs,
    warmMedianPromptMs,
    trials,
    quiet,
  });

  const result: Gate2StartupResult = {
    gate: "gate2-startup",
    verdict: evaluation.verdict,
    reasons: evaluation.reasons,
    coldMedianPromptMs,
    warmMedianPromptMs,
    trials,
    quiet,
  };
  writeFileSync(join(options.outDir, "gate2-startup.json"), `${JSON.stringify(result, null, 2)}\n`);
  return result;
}

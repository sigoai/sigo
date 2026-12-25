// Gate 2a: Cold and warm startup latency to an on-screen, controllable terminal prompt on packaged
// Sigo.app (SIGO-1058). The clock stops on the composited frame, not when the VT grid has the text.
import { mkdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";

import type { NativeDesktopClient } from "../../../tests/desktop-native-fixture.ts";
import { startMarkerWatch } from "../lib/marker-watch.ts";
import { medianOf, percentileRank } from "../lib/metrics-parse.ts";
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
/** Magenta cells next to the marker text; `watch-marker` finds them in the composited frame. */
const MARKER_BLOCK = "\\033[48;2;255;0;255m%0400d\\033[0m\\r\\n";
const STARTUP_TIMEOUT_MS = 20_000;

interface StartupMilestones {
  readonly connected: number;
  readonly firstRender: number;
  readonly promptText: number;
  readonly controlled: number;
}

/** Poll the automation seam until the prompt pane has text, a rendered frame, and terminal control. */
async function pollMilestones(
  client: NativeDesktopClient,
  tSpawn: number,
): Promise<StartupMilestones> {
  const seen: { -readonly [K in keyof StartupMilestones]?: number } = {};
  const deadline = tSpawn + STARTUP_TIMEOUT_MS;
  while (performance.now() < deadline) {
    const snap = await client.snapshot();
    const pane = snap.panes[0];
    if (pane && snap.connectionState === "connected") {
      seen.connected ??= performance.now() - tSpawn;
      const metrics = await client.paneMetrics(pane.paneId);
      if (metrics.renderCount > 0 && seen.firstRender === undefined) {
        seen.firstRender = performance.now() - tSpawn;
        // Opening Desktop only observes (ADR-0095), so the user turns to the pane once it shows.
        await client.call("test.window.clickTerminal", { paneId: pane.paneId });
      }
      if (metrics.controlState === "Controlled") seen.controlled ??= performance.now() - tSpawn;
      if (seen.promptText === undefined) {
        const grid = await client.paneGridText(pane.paneId);
        if (grid.text.includes(PROMPT_MARKER)) seen.promptText = performance.now() - tSpawn;
      }
    }
    const { connected, firstRender, promptText, controlled } = seen;
    if (
      connected !== undefined &&
      firstRender !== undefined &&
      promptText !== undefined &&
      controlled !== undefined
    ) {
      return { connected, firstRender, promptText, controlled };
    }
    await new Promise((r) => setTimeout(r, 25));
  }
  throw new Error(`Startup timed out; milestones reached: ${JSON.stringify(seen)}.`);
}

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
      `printf '${PROMPT_MARKER}\\r\\n${MARKER_BLOCK}' 0; exec /bin/zsh -f`,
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

    const watch = await startMarkerWatch();
    try {
      const tSpawn = performance.now();
      const app = await launchPackagedNshApp({
        stack,
        appBundlePath: options.appBundlePath,
        mode: options.appMode,
        waitForPanes: false,
      });
      const tHealth = performance.now();
      try {
        const milestones = app.client ? await pollMilestones(app.client, tSpawn) : undefined;
        const onScreen = (await watch.markerShownAt(STARTUP_TIMEOUT_MS)) - tSpawn;
        // A pure release bundle has no automation seam, so only the composited frame is observable.
        const {
          connected = onScreen,
          firstRender = onScreen,
          promptText = onScreen,
          controlled = onScreen,
        } = milestones ?? {};
        return {
          kind,
          trialIndex,
          processSpawnToHealthMs: Math.round(tHealth - tSpawn),
          processSpawnToConnectedMs: Math.round(connected),
          processSpawnToFirstRenderMs: Math.round(firstRender),
          processSpawnToPromptTextMs: Math.round(promptText),
          processSpawnToPromptMs: Math.round(Math.max(onScreen, controlled)),
        };
      } finally {
        await app.close();
      }
    } finally {
      watch.stop();
    }
  } finally {
    await stack.stop();
  }
}

/** Measure cold launch (trial 0) and warm launches (trials 1..N) to an on-screen terminal prompt. */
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
  const warmPromptMs = trials.filter((t) => t.kind === "warm").map((t) => t.processSpawnToPromptMs);
  const warmMedianPromptMs = medianOf(warmPromptMs);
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
    warmP95PromptMs: percentileRank(warmPromptMs, 0.95),
    trials,
    quiet,
  };
  writeFileSync(join(options.outDir, "gate2-startup.json"), `${JSON.stringify(result, null, 2)}\n`);
  return result;
}

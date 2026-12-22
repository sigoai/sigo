// Gate 5: 12-pane idle and active memory footprint (physical footprint + RSS + optional vmmap)
// on packaged production Sigo.app, with WebKit XPC helper tracking.
import { mkdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";

import { discoverWebKitHelperPids, sampleMemorySceneThreeTimes } from "../lib/memory-sampler.ts";
import { runDriver } from "../lib/native-driver.ts";
import {
  buildGridSpaceSeed,
  ensureCjkPayloadFile,
  launchPackagedNshApp,
  startProductPathStack,
  type AppBuildMode,
} from "../lib/product-env.ts";
import { mergeQuietMetadata, waitForQuietMachine } from "../lib/quiet-guard.ts";
import { execHc } from "../lib/shared/core.ts";
import { evaluateGate5 } from "../lib/thresholds.ts";
import type { Gate5Result, MemorySceneSample } from "../lib/types.ts";

export interface Gate5Options {
  readonly outDir: string;
  readonly appBundlePath: string;
  readonly appMode: AppBuildMode;
  readonly daemonBin?: string;
  readonly settleMs?: number;
  readonly includeActiveFlood?: boolean;
  readonly includeWebSurface?: boolean;
  readonly captureVmmap?: boolean;
  readonly maxLoad?: number;
  readonly skipQuietWait?: boolean;
}

async function measureNshMemory(
  options: Gate5Options,
  gateDir: string,
): Promise<MemorySceneSample[]> {
  const settleMs = options.settleMs ?? 20_000;
  const nshDir = join(gateDir, "nsh");
  mkdirSync(nshDir, { recursive: true });
  const stack = await startProductPathStack({
    ...(options.daemonBin !== undefined && { daemonBin: options.daemonBin }),
    logDir: nshDir,
  });

  try {
    const addrs: string[] = [];
    for (let i = 0; i < 12; i += 1) {
      addrs.push(await stack.spawnCleanShell(`g5-nsh-${i}`));
    }
    await stack.seedLayout([
      buildGridSpaceSeed({
        spaceId: "g5-mem",
        spaceName: "Memory",
        tabId: "g5-tab",
        tabName: "Twelve",
        addresses: addrs,
        cols: 4,
        rows: 3,
      }),
    ]);

    const app = await launchPackagedNshApp({
      stack,
      appBundlePath: options.appBundlePath,
      mode: options.appMode,
    });

    try {
      runDriver(["move-resize", String(app.pid), "120", "80", "1200", "800"]);
      runDriver(["activate", String(app.pid)]);
      for (const addr of addrs) {
        execHc(stack.core, ["send", addr, "echo pane ready; uname -m\r"]);
      }
      if (options.includeWebSurface) {
        // Actively open and warm the real `sigo.webview` Web surface (`sigo-app://web/`) so real
        // WebKit XPC helper processes (WebContent, GPU, Networking) are live and measured.
        if (app.client) {
          await app.client.webviewOpenTab({ route: "/", title: "Sigo" });
          const webDeadline = Date.now() + 20_000;
          while (Date.now() < webDeadline) {
            const ws = await app.client.webviewState().catch(() => undefined);
            if (ws?.host.kind === "ready") {
              await app.client.webviewEval("document.readyState").catch(() => undefined);
              break;
            }
            await new Promise((r) => setTimeout(r, 200));
          }
        }
        // Wait for macOS WebKit XPC helpers belonging to Sigo to register with LaunchServices.
        const helperDeadline = Date.now() + 15_000;
        while (Date.now() < helperDeadline) {
          if (discoverWebKitHelperPids("Sigo").length > 0) break;
          await new Promise((r) => setTimeout(r, 250));
        }
      }
      await new Promise((r) => setTimeout(r, settleMs));
      const idleLoadBefore = await waitForQuietMachine({
        ...(options.maxLoad !== undefined && { maxLoad: options.maxLoad }),
        ...(options.skipQuietWait !== undefined && { skipWait: options.skipQuietWait }),
      });

      const scenes: MemorySceneSample[] = [];
      scenes.push(
        await sampleMemorySceneThreeTimes({
          scene: options.includeWebSurface ? "idle12-web" : "idle12",
          resolveAppPids: () => [app.pid],
          webkitAppName: "Sigo",
          daemonPid: stack.daemonPid,
          corePid: stack.corePid,
          role: "app",
          sceneDir: nshDir,
          captureVmmap: options.captureVmmap ?? true,
          ruleMode: "strict",
          initialLoadBefore: idleLoadBefore,
        }),
      );

      if (options.includeActiveFlood !== false) {
        const activeLoadBefore = await waitForQuietMachine({
          ...(options.maxLoad !== undefined && { maxLoad: options.maxLoad }),
          ...(options.skipQuietWait !== undefined && { skipWait: options.skipQuietWait }),
        });
        const payload = ensureCjkPayloadFile();
        for (const addr of addrs) {
          execHc(stack.core, ["send", addr, `while :; do cat '${payload}'; done\r`]);
        }
        await new Promise((r) => setTimeout(r, 15_000));
        scenes.push(
          await sampleMemorySceneThreeTimes({
            scene: "active12",
            resolveAppPids: () => [app.pid],
            webkitAppName: "Sigo",
            daemonPid: stack.daemonPid,
            corePid: stack.corePid,
            role: "app",
            sceneDir: nshDir,
            captureVmmap: false,
            ruleMode: "flood-aware",
            initialLoadBefore: activeLoadBefore,
          }),
        );
        for (const addr of addrs) {
          execHc(stack.core, ["send", addr, "\u0003"]);
        }
      }
      return scenes;
    } finally {
      await app.close();
    }
  } finally {
    await stack.stop();
  }
}

/** Run ADR-0087 Gate 5 memory benchmark on packaged Sigo.app. */
export async function runGate5(options: Gate5Options): Promise<Gate5Result> {
  const gateDir = join(options.outDir, "gate5");
  mkdirSync(gateDir, { recursive: true });
  await waitForQuietMachine({
    ...(options.maxLoad !== undefined && { maxLoad: options.maxLoad }),
    ...(options.skipQuietWait !== undefined && { skipWait: options.skipQuietWait }),
  });

  const nsh = await measureNshMemory(options, gateDir);

  const allQuiets = nsh.map((s) => s.quiet);
  const quiet = mergeQuietMetadata(allQuiets, "flood-aware");
  const evaluation = evaluateGate5({
    nsh,
    quiet,
  });

  const result: Gate5Result = {
    gate: "gate5",
    verdict: evaluation.verdict,
    reasons: evaluation.reasons,
    nsh,
    webSurfaceIncluded: options.includeWebSurface ?? false,
    quiet,
  };
  writeFileSync(join(options.outDir, "gate5.json"), `${JSON.stringify(result, null, 2)}\n`);
  return result;
}

// Gate 5: 12-pane idle and active memory footprint (physical footprint + RSS + optional vmmap)
// on packaged production Sigo.app, with WebKit XPC helper tracking (ready for SIGO-1062 Web surface
// re-run) and optional apples-to-apples Electron comparison before Stage 12 deletes Electron.
import { execFileSync } from "node:child_process";
import { mkdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";

import { execHc } from "../../workbench-94/isolated-workbench/core.ts";
import { parseFootprintBytesOutput } from "../../workbench-94/metrics.ts";
import {
  collectDescendantPids,
  medianOf,
  parseLsAppInfoWebKitHelpers,
  parsePsTimeTable,
} from "../lib/metrics-parse.ts";
import { runDriver } from "../lib/native-driver.ts";
import {
  buildGridSpaceSeed,
  ensureCjkPayloadFile,
  launchPackagedNshApp,
  startProductPathStack,
  type AppBuildMode,
} from "../lib/product-env.ts";
import { mergeQuietMetadata, startQuietSampler, waitForQuietMachine } from "../lib/quiet-guard.ts";
import { evaluateGate5 } from "../lib/thresholds.ts";
import type { Gate5Result, MemoryProcessEntry, MemorySceneSample } from "../lib/types.ts";

export interface Gate5Options {
  readonly outDir: string;
  readonly appBundlePath: string;
  readonly appMode: AppBuildMode;
  readonly daemonBin?: string;
  readonly settleMs?: number;
  readonly includeActiveFlood?: boolean;
  readonly includeWebSurface?: boolean;
  readonly compareElectron?: boolean;
  readonly captureVmmap?: boolean;
  readonly maxLoad?: number;
  readonly skipQuietWait?: boolean;
}

const BYTES_PER_MIB = 1024 * 1024;

function runShTrim(cmd: string, args: readonly string[]): string {
  return execFileSync(cmd, [...args], {
    encoding: "utf8",
    maxBuffer: 32 * BYTES_PER_MIB,
    timeout: 30_000,
  }).trim();
}

function discoverWebKitHelperPids(
  appName: string,
): { readonly pid: number; readonly name: string }[] {
  try {
    const raw = runShTrim("lsappinfo", ["list"]);
    return parseLsAppInfoWebKitHelpers(raw, appName);
  } catch {
    return [];
  }
}

function captureMemorySnapshot(params: {
  readonly appPids: readonly number[];
  readonly webkitHelpers: readonly { readonly pid: number; readonly name: string }[];
  readonly daemonPid: number;
  readonly corePid: number;
  readonly role: "app" | "electron";
  readonly outPrefix: string;
}): {
  readonly appFootprintMiB: number;
  readonly appRssMiB: number;
  readonly webkitFootprintMiB: number;
  readonly daemonFootprintMiB: number;
  readonly coreFootprintMiB: number;
  readonly processes: MemoryProcessEntry[];
} {
  const psRows = parsePsTimeTable(runShTrim("ps", ["-Ao", "pid=,ppid=,pcpu=,time=,rss=,comm="]));
  const psByPid = new Map(psRows.map((r) => [r.pid, r]));
  const webkitPidSet = new Set(params.webkitHelpers.map((h) => h.pid));
  const allTargetPids = [
    ...new Set([
      ...params.appPids,
      ...params.webkitHelpers.map((h) => h.pid),
      params.daemonPid,
      params.corePid,
    ]),
  ].filter((p) => p > 0);

  let footprintRaw = "";
  try {
    footprintRaw = runShTrim("/usr/bin/footprint", [
      "-f",
      "bytes",
      "--noCategories",
      ...allTargetPids.flatMap((p) => ["-p", String(p)]),
    ]);
    writeFileSync(`${params.outPrefix}.footprint.txt`, `${footprintRaw}\n`);
  } catch {
    // Fall back to ps RSS if footprint is restricted.
  }
  const fpMap = parseFootprintBytesOutput(footprintRaw);

  const processes: MemoryProcessEntry[] = [];
  let appFootprintMiB = 0;
  let appRssMiB = 0;
  let webkitFootprintMiB = 0;
  let daemonFootprintMiB = 0;
  let coreFootprintMiB = 0;

  for (const pid of allTargetPids) {
    const row = psByPid.get(pid);
    const rssMiB = (row?.rssKiB ?? 0) / 1024;
    const fp = fpMap.get(pid);
    const footprintMiB = fp ? fp.footprintBytes / BYTES_PER_MIB : rssMiB;
    const peakFootprintMiB = fp ? fp.peakFootprintBytes / BYTES_PER_MIB : rssMiB;
    const helper = params.webkitHelpers.find((h) => h.pid === pid);

    let entryRole: MemoryProcessEntry["role"] = "other";
    if (pid === params.daemonPid) {
      entryRole = "daemon";
      daemonFootprintMiB += footprintMiB;
    } else if (pid === params.corePid) {
      entryRole = "core";
      coreFootprintMiB += footprintMiB;
    } else if (webkitPidSet.has(pid)) {
      entryRole = "webkit-helper";
      webkitFootprintMiB += footprintMiB;
      appFootprintMiB += footprintMiB;
      appRssMiB += rssMiB;
    } else if (params.appPids.includes(pid)) {
      entryRole = params.role;
      appFootprintMiB += footprintMiB;
      appRssMiB += rssMiB;
    }

    processes.push({
      pid,
      name: helper?.name ?? row?.comm ?? String(pid),
      role: entryRole,
      footprintMiB: Math.round(footprintMiB * 10) / 10,
      peakFootprintMiB: Math.round(peakFootprintMiB * 10) / 10,
      rssMiB: Math.round(rssMiB * 10) / 10,
    });
  }

  return {
    appFootprintMiB: Math.round(appFootprintMiB * 10) / 10,
    appRssMiB: Math.round(appRssMiB * 10) / 10,
    webkitFootprintMiB: Math.round(webkitFootprintMiB * 10) / 10,
    daemonFootprintMiB: Math.round(daemonFootprintMiB * 10) / 10,
    coreFootprintMiB: Math.round(coreFootprintMiB * 10) / 10,
    processes,
  };
}

async function sampleSceneThreeTimes(params: {
  readonly scene: MemorySceneSample["scene"];
  readonly resolveAppPids: () => number[];
  readonly webkitAppName?: string;
  readonly daemonPid: number;
  readonly corePid: number;
  readonly role: "app" | "electron";
  readonly sceneDir: string;
  readonly captureVmmap: boolean;
  readonly ruleMode: "strict" | "flood-aware";
}): Promise<MemorySceneSample> {
  const quietSampler = startQuietSampler({
    roles: {
      appPids: params.resolveAppPids(),
      daemonPids: [params.daemonPid],
      corePids: [params.corePid],
    },
    ruleMode: params.ruleMode,
  });

  const footprintSamplesMiB: number[] = [];
  const rssSamplesMiB: number[] = [];
  let lastSnap: ReturnType<typeof captureMemorySnapshot> | undefined;

  for (let i = 1; i <= 3; i += 1) {
    if (i > 1) await new Promise((r) => setTimeout(r, 10_000));
    const appPids = params.resolveAppPids();
    const webkitHelpers = params.webkitAppName
      ? discoverWebKitHelperPids(params.webkitAppName)
      : [];
    lastSnap = captureMemorySnapshot({
      appPids,
      webkitHelpers,
      daemonPid: params.daemonPid,
      corePid: params.corePid,
      role: params.role,
      outPrefix: join(params.sceneDir, `${params.scene}-${i}`),
    });
    footprintSamplesMiB.push(lastSnap.appFootprintMiB);
    rssSamplesMiB.push(lastSnap.appRssMiB);
  }

  let vmmapSummaryFile: string | undefined;
  const primaryPid = params.resolveAppPids()[0];
  if (params.captureVmmap && primaryPid) {
    try {
      const vmmapRaw = runShTrim("vmmap", ["--summary", String(primaryPid)]);
      vmmapSummaryFile = join(params.sceneDir, `${params.scene}-vmmap.txt`);
      writeFileSync(vmmapSummaryFile, `${vmmapRaw}\n`);
    } catch {
      // vmmap may require developer mode; footprint remains canonical.
    }
  }

  const quiet = await quietSampler.stop();
  return {
    scene: params.scene,
    medianFootprintMiB: Math.round(medianOf(footprintSamplesMiB) * 10) / 10,
    medianRssMiB: Math.round(medianOf(rssSamplesMiB) * 10) / 10,
    footprintSamplesMiB,
    rssSamplesMiB,
    webkitHelperFootprintMiB: lastSnap?.webkitFootprintMiB ?? 0,
    daemonFootprintMiB: lastSnap?.daemonFootprintMiB ?? 0,
    coreFootprintMiB: lastSnap?.coreFootprintMiB ?? 0,
    ...(vmmapSummaryFile !== undefined && { vmmapSummaryFile }),
    processes: lastSnap?.processes ?? [],
    quiet,
  };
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
      await new Promise((r) => setTimeout(r, settleMs));

      const scenes: MemorySceneSample[] = [];
      scenes.push(
        await sampleSceneThreeTimes({
          scene: options.includeWebSurface ? "idle12-web" : "idle12",
          resolveAppPids: () => [app.pid],
          webkitAppName: "Sigo",
          daemonPid: stack.daemonPid,
          corePid: stack.corePid,
          role: "app",
          sceneDir: nshDir,
          captureVmmap: options.captureVmmap ?? true,
          ruleMode: "strict",
        }),
      );

      if (options.includeActiveFlood !== false) {
        const payload = ensureCjkPayloadFile();
        for (const addr of addrs) {
          execHc(stack.core, ["send", addr, `while :; do cat '${payload}'; done\r`]);
        }
        await new Promise((r) => setTimeout(r, 15_000));
        scenes.push(
          await sampleSceneThreeTimes({
            scene: "active12",
            resolveAppPids: () => [app.pid],
            webkitAppName: "Sigo",
            daemonPid: stack.daemonPid,
            corePid: stack.corePid,
            role: "app",
            sceneDir: nshDir,
            captureVmmap: false,
            ruleMode: "flood-aware",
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

async function measureElectronMemory(
  options: Gate5Options,
  gateDir: string,
): Promise<MemorySceneSample[]> {
  const settleMs = options.settleMs ?? 20_000;
  const electronDir = join(gateDir, "electron");
  mkdirSync(electronDir, { recursive: true });
  const stack = await startProductPathStack({
    ...(options.daemonBin !== undefined && { daemonBin: options.daemonBin }),
    logDir: electronDir,
  });

  try {
    const addrs: string[] = [];
    for (let i = 0; i < 12; i += 1) {
      addrs.push(await stack.spawnCleanShell(`g5-electron-${i}`));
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

    const { launchDesktop } = await import("../../../tests/desktop-fixture.ts");
    const app = await launchDesktop(stack.root, undefined, {
      env: {
        HC_SOCKET: stack.core.socketPath,
        SIGO_STATE_DIR: stack.stateDir,
        SIGO_DESKTOP_DAEMON_MODE: "external",
      },
      manageDaemon: false,
      launchTimeoutMs: 60_000,
    });
    try {
      const page = await app.firstWindow({ timeout: 60_000 });
      const mainPid = await app.evaluate(() => process.pid);
      await page
        .locator('[data-space-id="g5-mem"]')
        .first()
        .click({ timeout: 30_000 })
        .catch(() => undefined);
      for (const addr of addrs) {
        execHc(stack.core, ["send", addr, "echo pane ready; uname -m\r"]);
      }
      await new Promise((r) => setTimeout(r, settleMs));

      const resolveElectronPids = () => {
        const rows = parsePsTimeTable(
          runShTrim("ps", ["-Ao", "pid=,ppid=,pcpu=,time=,rss=,comm="]),
        );
        const tree = collectDescendantPids(rows, [mainPid]);
        tree.delete(stack.daemonPid);
        return [...tree];
      };

      const scenes: MemorySceneSample[] = [];
      scenes.push(
        await sampleSceneThreeTimes({
          scene: "idle12",
          resolveAppPids: resolveElectronPids,
          daemonPid: stack.daemonPid,
          corePid: stack.corePid,
          role: "electron",
          sceneDir: electronDir,
          captureVmmap: false,
          ruleMode: "strict",
        }),
      );
      return scenes;
    } finally {
      await app.close();
    }
  } finally {
    await stack.stop();
  }
}

/** Run ADR-0087 Gate 5 memory benchmark on packaged Sigo.app (+ optional Electron baseline). */
export async function runGate5(options: Gate5Options): Promise<Gate5Result> {
  const gateDir = join(options.outDir, "gate5");
  mkdirSync(gateDir, { recursive: true });
  await waitForQuietMachine({
    ...(options.maxLoad !== undefined && { maxLoad: options.maxLoad }),
    ...(options.skipQuietWait !== undefined && { skipWait: options.skipQuietWait }),
  });

  const nsh = await measureNshMemory(options, gateDir);
  const electronBaseline = options.compareElectron
    ? await measureElectronMemory(options, gateDir)
    : undefined;

  const allQuiets = [...nsh.map((s) => s.quiet), ...(electronBaseline ?? []).map((s) => s.quiet)];
  const quiet = mergeQuietMetadata(allQuiets, "flood-aware");
  const evaluation = evaluateGate5({
    nsh,
    ...(electronBaseline !== undefined && { electronBaseline }),
    quiet,
  });

  const result: Gate5Result = {
    gate: "gate5",
    verdict: evaluation.verdict,
    reasons: evaluation.reasons,
    nsh,
    ...(electronBaseline !== undefined && { electronBaseline }),
    webSurfaceIncluded: options.includeWebSurface ?? false,
    quiet,
  };
  writeFileSync(join(options.outDir, "gate5.json"), `${JSON.stringify(result, null, 2)}\n`);
  return result;
}

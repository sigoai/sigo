// Gate 9: QuickJS stall check on divider drag / tab switch + 12-agent steady-state scripted output
// CPU comparison between packaged production NSH Sigo.app and apps/desktop-electron (ADR-0087, SIGO-1058).
// CRITICAL: Run the Electron baseline before Stage 12 deletes `apps/desktop-electron`.
import { execFileSync } from "node:child_process";
import { mkdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";

import {
  collectDescendantPids,
  parseLsAppInfoWebKitHelpers,
  parsePsTimeTable,
} from "../lib/metrics-parse.ts";
import { runDriver } from "../lib/native-driver.ts";
import {
  BENCH_ROOT,
  buildGridSpaceSeed,
  launchPackagedNshApp,
  startProductPathStack,
  type AppBuildMode,
} from "../lib/product-env.ts";
import { mergeQuietMetadata, startQuietSampler, waitForQuietMachine } from "../lib/quiet-guard.ts";
import { evaluateGate9 } from "../lib/thresholds.ts";
import type { Gate9Result, SteadyCpuMeasurement } from "../lib/types.ts";
import { runShellStallCheck } from "./gate9-shell-stall.ts";

export interface Gate9Options {
  readonly outDir: string;
  readonly appBundlePath: string;
  readonly appMode: AppBuildMode;
  readonly daemonBin?: string;
  readonly durationSec?: number;
  readonly compareElectron?: boolean;
  readonly includeShellStall?: boolean;
  readonly unfocusedFpsCap?: number;
  readonly maxLoad?: number;
  readonly skipQuietWait?: boolean;
}

const ORIGIN = { x: 160, y: 100 } as const;
const WINDOW_W = 1200;
const WINDOW_H = 800;

function readPsSnapshot(): Map<
  number,
  { readonly cpuPct: number; readonly cpuTimeSec: number; readonly ppid: number }
> {
  const raw = execFileSync("ps", ["-Ao", "pid=,ppid=,pcpu=,time=,rss=,comm="], {
    encoding: "utf8",
    maxBuffer: 16 * 1024 * 1024,
  });
  const rows = parsePsTimeTable(raw);
  return new Map(
    rows.map((r) => [r.pid, { cpuPct: r.cpuPct, cpuTimeSec: r.cpuTimeSec, ppid: r.ppid }]),
  );
}

function sumCpuTimeSec(
  snapshot: ReadonlyMap<number, { readonly cpuTimeSec: number }>,
  pids: readonly number[],
): number {
  let total = 0;
  for (const pid of pids) {
    total += snapshot.get(pid)?.cpuTimeSec ?? 0;
  }
  return total;
}

function sumCpuPct(
  snapshot: ReadonlyMap<number, { readonly cpuPct: number }>,
  pids: readonly number[],
): number {
  let total = 0;
  for (const pid of pids) {
    total += snapshot.get(pid)?.cpuPct ?? 0;
  }
  return total;
}

function discoverSigoWebKitPids(): number[] {
  try {
    const raw = execFileSync("lsappinfo", ["list"], { encoding: "utf8" });
    return parseLsAppInfoWebKitHelpers(raw, "Sigo").map((h) => h.pid);
  } catch {
    return [];
  }
}

async function sampleSteadyWindow(params: {
  readonly runtime: "nsh" | "electron";
  readonly durationSec: number;
  readonly resolveAppPids: () => number[];
  readonly daemonPid: number;
  readonly corePid: number;
  readonly unfocusedFpsCap?: number;
  readonly initialLoadBefore?: number;
}): Promise<SteadyCpuMeasurement> {
  const quietSampler = startQuietSampler({
    roles: {
      appPids: params.resolveAppPids(),
      daemonPids: [params.daemonPid],
      corePids: [params.corePid],
    },
    ruleMode: "flood-aware",
    ...(params.initialLoadBefore !== undefined && {
      initialLoadBefore: params.initialLoadBefore,
    }),
  });

  const t0 = Date.now();
  const before = readPsSnapshot();
  const initialAppPids = params.resolveAppPids();
  const appTimeStart = sumCpuTimeSec(before, initialAppPids);
  const daemonTimeStart = sumCpuTimeSec(before, [params.daemonPid]);
  const coreTimeStart = sumCpuTimeSec(before, [params.corePid]);

  const cpuPctSamples: number[] = [];
  const endAt = t0 + params.durationSec * 1_000;
  while (Date.now() < endAt) {
    await new Promise((r) => setTimeout(r, 500));
    const snap = readPsSnapshot();
    cpuPctSamples.push(sumCpuPct(snap, params.resolveAppPids()));
  }

  const after = readPsSnapshot();
  const elapsedSec = Math.max(0.1, (Date.now() - t0) / 1000);
  const finalAppPids = [...new Set([...initialAppPids, ...params.resolveAppPids()])];
  const appCpuTimeDeltaSec = Math.max(0, sumCpuTimeSec(after, finalAppPids) - appTimeStart);
  const daemonCpuTimeDeltaSec = Math.max(
    0,
    sumCpuTimeSec(after, [params.daemonPid]) - daemonTimeStart,
  );
  const coreCpuTimeDeltaSec = Math.max(0, sumCpuTimeSec(after, [params.corePid]) - coreTimeStart);
  const quiet = await quietSampler.stop();

  const meanPct =
    cpuPctSamples.length > 0 ? cpuPctSamples.reduce((a, b) => a + b, 0) / cpuPctSamples.length : 0;
  const peakPct = cpuPctSamples.length > 0 ? Math.max(...cpuPctSamples) : 0;

  return {
    runtime: params.runtime,
    durationSec: Math.round(elapsedSec * 10) / 10,
    appCpuTimeDeltaSec: Math.round(appCpuTimeDeltaSec * 100) / 100,
    appCpuPercentMean: Math.round(meanPct * 10) / 10,
    appCpuPercentPeak: Math.round(peakPct * 10) / 10,
    daemonCpuTimeDeltaSec: Math.round(daemonCpuTimeDeltaSec * 100) / 100,
    coreCpuTimeDeltaSec: Math.round(coreCpuTimeDeltaSec * 100) / 100,
    processCount: finalAppPids.length,
    ...(params.unfocusedFpsCap !== undefined && { unfocusedFpsCap: params.unfocusedFpsCap }),
    quiet,
  };
}

async function runNshSteadyCpu(
  options: Gate9Options,
  gateDir: string,
  unfocusedFpsCap?: number,
): Promise<SteadyCpuMeasurement> {
  const durationSec = options.durationSec ?? 30;
  const preRunLoadBefore = await waitForQuietMachine({
    ...(options.maxLoad !== undefined && { maxLoad: options.maxLoad }),
    ...(options.skipQuietWait !== undefined && { skipWait: options.skipQuietWait }),
  });

  const tag = unfocusedFpsCap ? `nsh-cap-${unfocusedFpsCap}hz` : "nsh";
  const dir = join(gateDir, tag);
  mkdirSync(dir, { recursive: true });
  const stack = await startProductPathStack({
    ...(options.daemonBin !== undefined && { daemonBin: options.daemonBin }),
    logDir: dir,
  });

  try {
    const script = join(BENCH_ROOT, "helpers/steady-agent.py");
    const addrs: string[] = [];
    for (let i = 0; i < 12; i += 1) {
      addrs.push(
        await stack.spawnCommand(`g9-nsh-agent-${i}`, [
          "python3",
          script,
          String(i),
          String(durationSec + 45),
          "4.0",
        ]),
      );
    }
    await stack.seedLayout([
      buildGridSpaceSeed({
        spaceId: "g9-steady",
        spaceName: "Steady12",
        tabId: "tab-0",
        tabName: "Agents",
        addresses: addrs,
        cols: 4,
        rows: 3,
      }),
    ]);

    const app = await launchPackagedNshApp({
      stack,
      appBundlePath: options.appBundlePath,
      mode: options.appMode,
      env: {
        SIGO_PRESENT_MODE: "immediate",
        ...(unfocusedFpsCap !== undefined && { SIGO_UNFOCUSED_MAX_FPS: String(unfocusedFpsCap) }),
      },
    });

    try {
      runDriver([
        "move-resize",
        String(app.pid),
        String(ORIGIN.x),
        String(ORIGIN.y),
        String(WINDOW_W),
        String(WINDOW_H),
      ]);
      runDriver(["activate", String(app.pid)]);
      await new Promise((r) => setTimeout(r, 5_000));

      return await sampleSteadyWindow({
        runtime: "nsh",
        durationSec,
        resolveAppPids: () => [...new Set([app.pid, ...discoverSigoWebKitPids()])],
        daemonPid: stack.daemonPid,
        corePid: stack.corePid,
        ...(unfocusedFpsCap !== undefined && { unfocusedFpsCap }),
        initialLoadBefore: preRunLoadBefore,
      });
    } finally {
      await app.close();
    }
  } finally {
    await stack.stop();
  }
}

async function runElectronSteadyCpu(
  options: Gate9Options,
  gateDir: string,
): Promise<SteadyCpuMeasurement> {
  const durationSec = options.durationSec ?? 30;
  const preRunLoadBefore = await waitForQuietMachine({
    ...(options.maxLoad !== undefined && { maxLoad: options.maxLoad }),
    ...(options.skipQuietWait !== undefined && { skipWait: options.skipQuietWait }),
  });

  const dir = join(gateDir, "electron");
  mkdirSync(dir, { recursive: true });
  const stack = await startProductPathStack({
    ...(options.daemonBin !== undefined && { daemonBin: options.daemonBin }),
    logDir: dir,
  });

  try {
    const script = join(BENCH_ROOT, "helpers/steady-agent.py");
    const addrs: string[] = [];
    for (let i = 0; i < 12; i += 1) {
      addrs.push(
        await stack.spawnCommand(`g9-electron-agent-${i}`, [
          "python3",
          script,
          String(i),
          String(durationSec + 60),
          "4.0",
        ]),
      );
    }
    await stack.seedLayout([
      buildGridSpaceSeed({
        spaceId: "g9-steady",
        spaceName: "Steady12",
        tabId: "tab-0",
        tabName: "Agents",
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
      await app.evaluate(
        ({ BrowserWindow }, bounds) => {
          const win = BrowserWindow.getAllWindows()[0];
          win?.setBounds(bounds);
          win?.show();
        },
        { x: ORIGIN.x, y: ORIGIN.y, width: WINDOW_W, height: WINDOW_H },
      );
      await page
        .locator('[data-space-id="g9-steady"]')
        .first()
        .click({ timeout: 30_000 })
        .catch(() => undefined);
      await new Promise((r) => setTimeout(r, 6_000));

      const resolveElectronPids = () => {
        const raw = execFileSync("ps", ["-Ao", "pid=,ppid=,pcpu=,time=,rss=,comm="], {
          encoding: "utf8",
          maxBuffer: 16 * 1024 * 1024,
        });
        const rows = parsePsTimeTable(raw);
        const tree = collectDescendantPids(rows, [mainPid]);
        tree.delete(stack.daemonPid);
        return [...tree];
      };

      return await sampleSteadyWindow({
        runtime: "electron",
        durationSec,
        resolveAppPids: resolveElectronPids,
        daemonPid: stack.daemonPid,
        corePid: stack.corePid,
        initialLoadBefore: preRunLoadBefore,
      });
    } finally {
      await app.close();
    }
  } finally {
    await stack.stop();
  }
}

/** Run ADR-0087 Gate 9 (shell stall check + 12-agent steady-state CPU vs apps/desktop-electron). */
export async function runGate9(options: Gate9Options): Promise<Gate9Result> {
  const gateDir = join(options.outDir, "gate9");
  mkdirSync(gateDir, { recursive: true });

  const shellStall =
    options.includeShellStall !== false ? await runShellStallCheck(options, gateDir) : undefined;
  const nshSteady = await runNshSteadyCpu(options, gateDir);
  const electronSteady =
    options.compareElectron !== false ? await runElectronSteadyCpu(options, gateDir) : undefined;

  // Per SIGO-1058 AC #3: if NSH steady CPU >= Electron (or explicitly requested), measure unfocused frame cap.
  const needsCapDiagnostic =
    options.unfocusedFpsCap !== undefined ||
    (electronSteady !== undefined &&
      nshSteady.appCpuTimeDeltaSec >= electronSteady.appCpuTimeDeltaSec);
  const unfocusedCapDiagnostic = needsCapDiagnostic
    ? await runNshSteadyCpu(options, gateDir, options.unfocusedFpsCap ?? 15)
    : undefined;

  const allQuiets = [
    ...(shellStall ? [shellStall.quiet] : []),
    nshSteady.quiet,
    ...(electronSteady ? [electronSteady.quiet] : []),
    ...(unfocusedCapDiagnostic ? [unfocusedCapDiagnostic.quiet] : []),
  ];
  const quiet = mergeQuietMetadata(allQuiets, "flood-aware");
  const evaluation = evaluateGate9({
    ...(shellStall !== undefined && { shellStall }),
    nshSteady,
    ...(electronSteady !== undefined && { electronSteady }),
    quiet,
  });

  const result: Gate9Result = {
    gate: "gate9",
    verdict: evaluation.verdict,
    reasons: evaluation.reasons,
    ...(shellStall !== undefined && { shellStall }),
    nshSteady,
    ...(electronSteady !== undefined && { electronSteady }),
    ...(unfocusedCapDiagnostic !== undefined && { unfocusedCapDiagnostic }),
    quiet,
  };
  writeFileSync(join(options.outDir, "gate9.json"), `${JSON.stringify(result, null, 2)}\n`);
  return result;
}

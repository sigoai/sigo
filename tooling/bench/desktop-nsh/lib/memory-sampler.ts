// Physical footprint (`/usr/bin/footprint`), RSS (`ps`), WebKit XPC helper (`lsappinfo`),
// and optional `vmmap` memory snapshot helpers for Gate 5 (ADR-0087, SIGO-1058 / SIGO-1062).
import { execFileSync } from "node:child_process";
import { writeFileSync } from "node:fs";
import { join } from "node:path";

import { parseFootprintBytesOutput } from "../../workbench-94/metrics.ts";
import { medianOf, parseLsAppInfoWebKitHelpers, parsePsTimeTable } from "./metrics-parse.ts";
import { startQuietSampler } from "./quiet-guard.ts";
import type { MemoryProcessEntry, MemorySceneSample } from "./types.ts";

const BYTES_PER_MIB = 1024 * 1024;

export function runShTrim(cmd: string, args: readonly string[]): string {
  return execFileSync(cmd, [...args], {
    encoding: "utf8",
    maxBuffer: 32 * BYTES_PER_MIB,
    timeout: 30_000,
  }).trim();
}

export function discoverWebKitHelperPids(
  appName: string,
): { readonly pid: number; readonly name: string }[] {
  try {
    const raw = runShTrim("lsappinfo", ["list"]);
    return parseLsAppInfoWebKitHelpers(raw, appName);
  } catch {
    return [];
  }
}

export function captureMemorySnapshot(params: {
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

export async function sampleMemorySceneThreeTimes(params: {
  readonly scene: MemorySceneSample["scene"];
  readonly resolveAppPids: () => number[];
  readonly webkitAppName?: string;
  readonly daemonPid: number;
  readonly corePid: number;
  readonly role: "app" | "electron";
  readonly sceneDir: string;
  readonly captureVmmap: boolean;
  readonly ruleMode: "strict" | "flood-aware";
  readonly initialLoadBefore?: number;
}): Promise<MemorySceneSample> {
  const quietSampler = startQuietSampler({
    roles: {
      appPids: params.resolveAppPids(),
      daemonPids: [params.daemonPid],
      corePids: [params.corePid],
    },
    ruleMode: params.ruleMode,
    ...(params.initialLoadBefore !== undefined && {
      initialLoadBefore: params.initialLoadBefore,
    }),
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

// Throwaway SIGO-1041 gate 5 (memory) Electron side: 12 idle `zsh -f` panes in one Tab (4x3), 1200x800 pt on the
// 120 Hz built-in display, isolated herdr-core + isolated Electron userData (reuses the workbench-94 / desktop-fixture helpers).
// Scenes: A = 12 idle panes; B = A + local Settings page open (Web content in the same renderer); C = 12 panes CJK flood.
// Usage: node prototypes/nsh-poc/scripts/electron-memory-scene.ts [--out <dir>] [--skip-flood]
import { execFileSync } from "node:child_process";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { join, resolve } from "node:path";

import type { ElectronApplication, Page } from "@playwright/test";

import {
  createIsolatedCoreHandle,
  execHc,
  readCorePid,
  resolveHcBinary,
  seedLayoutSnapshot,
  spawnTerminalRpc,
  waitForPidExit,
} from "../../../tooling/bench/workbench-94/isolated-workbench/core.ts";
import { parseFootprintBytesOutput } from "../../../tooling/bench/workbench-94/metrics.ts";
import { detectConnectedDisplays } from "../../../tooling/bench/workbench-94/os-sampler.ts";
import { launchDesktop } from "../../../tooling/tests/desktop-fixture.ts";

const REPO = resolve(import.meta.dirname, "../../..");
const args = process.argv.slice(2);
const outDir = resolve(
  args.includes("--out")
    ? args[args.indexOf("--out") + 1]!
    : join(REPO, "prototypes/nsh-poc/target/evidence/electron-memory"),
);
const skipFlood = args.includes("--skip-flood");
const PAYLOAD = join(REPO, "prototypes/nsh-poc/target/payloads/sgr-cjk-50mb.txt");
const MiB = 1024 * 1024;
const log = (msg: string) => console.error(`[electron-memory] ${new Date().toISOString()} ${msg}`);
const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));
const sh = (cmd: string, argv: readonly string[]) =>
  execFileSync(cmd, [...argv], { encoding: "utf8", maxBuffer: 64 * MiB, timeout: 60_000 }).trim();

mkdirSync(outDir, { recursive: true });

interface ProcRow {
  pid: number;
  ppid: number;
  rssKiB: number;
  comm: string;
}

function psTable(): ProcRow[] {
  return sh("ps", ["-A", "-o", "pid=,ppid=,rss=,comm="])
    .split("\n")
    .map((line) => /^\s*(\d+)\s+(\d+)\s+(\d+)\s+(.*)$/.exec(line))
    .filter((m): m is RegExpExecArray => m !== null)
    .map((m) => ({ pid: Number(m[1]), ppid: Number(m[2]), rssKiB: Number(m[3]), comm: m[4]! }));
}

function descendants(rows: readonly ProcRow[], root: number): ProcRow[] {
  const out: ProcRow[] = [];
  const queue = [root];
  while (queue.length > 0) {
    const pid = queue.shift()!;
    const row = rows.find((r) => r.pid === pid);
    if (row) out.push(row);
    for (const child of rows.filter((r) => r.ppid === pid)) queue.push(child.pid);
  }
  return out;
}

async function sampleScene(
  app: ElectronApplication,
  mainPid: number,
  corePid: number,
  scene: string,
  index: number,
) {
  const metrics = await app.evaluate(({ app: electronApp }) =>
    electronApp.getAppMetrics().map((m) => ({
      pid: m.pid,
      type: m.type,
      serviceName: m.serviceName ?? null,
      name: m.name ?? null,
      workingSetKiB: m.memory.workingSetSize,
      privateKiB: m.memory.privateBytes ?? null,
    })),
  );
  const rows = psTable();
  const tree = descendants(rows, mainPid);
  const coreTree = descendants(rows, corePid);
  const electronPids = new Set(metrics.map((m) => m.pid));
  const allPids = [...new Set([...tree.map((r) => r.pid), corePid])];
  const footprintArgs = ["-f", "bytes", "--noCategories", ...allPids.flatMap((p) => ["-p", String(p)])];
  const footprintRaw = sh("/usr/bin/footprint", footprintArgs);
  writeFileSync(join(outDir, `footprint-${scene}-${index}.txt`), `${footprintRaw}\n`);
  const fp = parseFootprintBytesOutput(footprintRaw);
  const processes = tree.map((r) => {
    const m = metrics.find((x) => x.pid === r.pid);
    return {
      pid: r.pid,
      ppid: r.ppid,
      comm: r.comm,
      electronType: m?.type ?? null,
      electronName: m?.name ?? m?.serviceName ?? null,
      inElectronAppTree: electronPids.has(r.pid),
      footprintMiB: (fp.get(r.pid)?.footprintBytes ?? Number.NaN) / MiB,
      rssMiB: r.rssKiB / 1024,
    };
  });
  const electron = processes.filter((p) => p.inElectronAppTree);
  const others = processes.filter((p) => !p.inElectronAppTree);
  const sum = (xs: readonly { footprintMiB: number; rssMiB: number }[]) => ({
    footprintMiB: xs.reduce((s, x) => s + x.footprintMiB, 0),
    rssMiB: xs.reduce((s, x) => s + x.rssMiB, 0),
  });
  const coreRow = rows.find((r) => r.pid === corePid);
  const sample = {
    scene,
    index,
    at: new Date().toISOString(),
    loadAvg: sh("sysctl", ["-n", "vm.loadavg"]),
    electronAppTree: electron,
    electronSum: sum(electron),
    excludedDescendants: others,
    herdrCore: {
      pid: corePid,
      footprintMiB: (fp.get(corePid)?.footprintBytes ?? Number.NaN) / MiB,
      rssMiB: (coreRow?.rssKiB ?? Number.NaN) / 1024,
      ptyChildren: coreTree.length - 1,
      ptyChildrenRssMiB: coreTree.filter((r) => r.pid !== corePid).reduce((s, r) => s + r.rssKiB, 0) / 1024,
    },
    electronGetAppMetrics: metrics,
  };
  writeFileSync(join(outDir, `sample-${scene}-${index}.json`), `${JSON.stringify(sample, null, 2)}\n`);
  log(
    `${scene}#${index}: electron footprint ${sample.electronSum.footprintMiB.toFixed(1)} MiB, rss ${sample.electronSum.rssMiB.toFixed(1)} MiB (${electron.length} procs); load ${sample.loadAvg}`,
  );
  return sample;
}

type Sample = Awaited<ReturnType<typeof sampleScene>>;

async function sampleThree(app: ElectronApplication, mainPid: number, corePid: number, scene: string) {
  const samples: Sample[] = [];
  for (let i = 1; i <= 3; i += 1) {
    if (i > 1) await sleep(10_000);
    samples.push(await sampleScene(app, mainPid, corePid, scene, i));
  }
  return samples;
}

async function visiblePaneCount(page: Page): Promise<number> {
  return page.locator(".workbench-tree:not([hidden]) [data-slot=pane-card] .terminal-viewport").count();
}

async function main() {
  const hc = resolveHcBinary();
  const root = mkdtempSync("/tmp/sigo-1041-em-");
  const core = createIsolatedCoreHandle(hc, join(root, "core"));
  let corePid: number | undefined;
  let app: ElectronApplication | undefined;
  const addrs: string[] = [];
  const meta: Record<string, unknown> = { root, startedAt: new Date().toISOString() };
  try {
    execHc(core, ["server", "start"]);
    corePid = readCorePid(core);
    log(`isolated herdr-core pid ${corePid} socket ${core.socketPath}`);
    for (let i = 1; i <= 12; i += 1) {
      addrs.push(
        await spawnTerminalRpc(core.socketPath, {
          cwd: core.root,
          name: `mem-${i}`,
          argv: [
            "/usr/bin/env",
            "-i",
            `HOME=${core.root}`,
            "PATH=/usr/bin:/bin:/usr/sbin:/sbin",
            "TERM=xterm-256color",
            "LANG=en_US.UTF-8",
            `PS1=mem${i}% `,
            "/bin/zsh",
            "-f",
          ],
        }),
      );
    }
    const block = (i: number) => ({ id: `mem-pane-${i + 1}`, type: "block" as const, content: { terminal: addrs[i]! } });
    const grid = {
      id: "mem-grid",
      type: "column" as const,
      children: [0, 1, 2].map((r) => ({
        id: `mem-row-${r + 1}`,
        type: "row" as const,
        children: [0, 1, 2, 3].map((c) => block(r * 4 + c)),
      })),
    };
    await seedLayoutSnapshot(core.socketPath, [
      { id: "mem", name: "Memory", folder: "", tabs: [{ id: "mem-tab", name: "Twelve", root: grid }] },
    ]);

    const displays = detectConnectedDisplays();
    const target = displays.find((d) => d.refreshHz >= 119) ?? displays[0]!;
    meta.displays = displays;
    meta.targetDisplay = target;

    log("launching isolated Electron desktop");
    app = await launchDesktop(core.root, undefined, { env: { HC_SOCKET: core.socketPath }, launchTimeoutMs: 120_000 });
    const page = await app.firstWindow({ timeout: 120_000 });
    const mainPid = await app.evaluate(() => process.pid);
    meta.versions = await app.evaluate(() => ({ ...process.versions }));
    meta.mainPid = mainPid;

    await app.evaluate(
      ({ BrowserWindow, screen }, t) => {
        const win = BrowserWindow.getAllWindows()[0];
        if (!win) throw new Error("no window");
        const d =
          screen.getAllDisplays().find((x) => Math.abs(x.bounds.x - t.x) <= 4 && Math.abs(x.bounds.y - t.y) <= 4) ??
          screen.getPrimaryDisplay();
        const a = d.workArea;
        win.setBounds({
          x: a.x + Math.floor((a.width - 1200) / 2),
          y: a.y + Math.floor((a.height - 800) / 2),
          width: 1200,
          height: 800,
        });
        win.showInactive();
      },
      { x: target.x, y: target.y },
    );

    await page.locator('[data-space-id="mem"]').first().click({ timeout: 120_000 });
    const deadline = Date.now() + 120_000;
    while ((await visiblePaneCount(page)) < 12 && Date.now() < deadline) await sleep(500);
    const panes = await visiblePaneCount(page);
    meta.visiblePanes = panes;
    if (panes !== 12) throw new Error(`expected 12 visible terminal viewports, saw ${panes}`);
    meta.windowProbe = await page.evaluate(() => ({
      innerWidth: window.innerWidth,
      innerHeight: window.innerHeight,
      devicePixelRatio: window.devicePixelRatio,
      url: location.href,
      canvases: document.querySelectorAll(".workbench-tree:not([hidden]) canvas").length,
    }));
    meta.windowBounds = await app.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows()[0]?.getBounds());
    const mediaId = await app.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows()[0]?.getMediaSourceId());
    const windowId = /^window:(\d+):/.exec(mediaId ?? "")?.[1];
    meta.cgWindowId = windowId;

    for (const addr of addrs) execHc(core, ["send", addr, "echo pane ready; uname -m\r"]);
    log("12 panes visible; settling 30 s idle");
    await sleep(30_000);
    if (windowId) sh("screencapture", ["-x", "-o", "-l", windowId, join(outDir, "scene-12-idle.png")]);
    const idle = await sampleThree(app, mainPid, corePid, "idle12");

    // Scene B: open local Settings (Web content in the same renderer process) via router navigation without reload.
    log("opening Settings page (?settings=general) without reload");
    await page.evaluate(() => {
      const url = new URL(location.href);
      url.searchParams.set("settings", "general");
      history.pushState(history.state, "", url.href);
      dispatchEvent(new PopStateEvent("popstate", { state: history.state }));
    });
    let settingsOpen = false;
    try {
      await page.getByRole("dialog").first().waitFor({ state: "visible", timeout: 20_000 });
      settingsOpen = true;
    } catch {
      settingsOpen = false;
    }
    meta.settingsOpen = settingsOpen;
    meta.settingsUrl = page.url();
    let web: Sample[] | undefined;
    if (settingsOpen) {
      await sleep(30_000);
      if (windowId) sh("screencapture", ["-x", "-o", "-l", windowId, join(outDir, "scene-12-plus-settings.png")]);
      web = await sampleThree(app, mainPid, corePid, "idle12-settings");
      await page.keyboard.press("Escape");
      await sleep(2_000);
    }

    let flood: Sample[] | undefined;
    if (!skipFlood) {
      log("starting CJK flood in all 12 panes");
      for (const addr of addrs) execHc(core, ["send", addr, `while :; do cat ${PAYLOAD}; done\r`]);
      await sleep(30_000);
      if (windowId) sh("screencapture", ["-x", "-o", "-l", windowId, join(outDir, "scene-12-cjk-flood.png")]);
      flood = await sampleThree(app, mainPid, corePid, "flood12");
      for (const addr of addrs) execHc(core, ["send", addr, "\u0003"]);
      await sleep(2_000);
    }

    const median = (xs: number[]) => [...xs].sort((a, b) => a - b)[Math.floor(xs.length / 2)]!;
    const summarize = (samples: Sample[] | undefined) =>
      samples && {
        electronFootprintMiB: samples.map((s) => s.electronSum.footprintMiB),
        electronRssMiB: samples.map((s) => s.electronSum.rssMiB),
        medianElectronFootprintMiB: median(samples.map((s) => s.electronSum.footprintMiB)),
        medianElectronRssMiB: median(samples.map((s) => s.electronSum.rssMiB)),
        medianHerdrCoreFootprintMiB: median(samples.map((s) => s.herdrCore.footprintMiB)),
        medianExcludedFootprintMiB: median(
          samples.map((s) => s.excludedDescendants.reduce((t, p) => t + p.footprintMiB, 0)),
        ),
      };
    const summary = { meta, idle12: summarize(idle), idle12Settings: summarize(web), flood12: summarize(flood) };
    writeFileSync(join(outDir, "summary.json"), `${JSON.stringify(summary, null, 2)}\n`);
    log(`summary written to ${join(outDir, "summary.json")}`);
  } finally {
    await app?.close().catch((e: unknown) => log(`app close failed: ${String(e)}`));
    if (corePid !== undefined) {
      try {
        execHc(core, ["server", "stop"]);
      } catch {
        // Already stopped.
      }
      await waitForPidExit(corePid, "isolated herdr-core").catch(() => undefined);
    }
    rmSync(root, { recursive: true, force: true });
  }
}

try {
  await main();
} catch (error: unknown) {
  console.error(error instanceof Error ? (error.stack ?? error.message) : error);
  process.exitCode = 1;
}

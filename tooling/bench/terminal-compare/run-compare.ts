// SIGO-318 one-shot same-machine comparison orchestrator:
// On the same Mac, same isolated core, same font family & size (JetBrains Mono 14), and same window size (1200x800 pt),
// sequentially runs the following on Ghostty 1.4.0 and Sigo desktop:
//   1. Key-to-pixel (one run each at 60Hz and 120Hz, 120 samples, valid >= 100)
//   2. Throughput (seq 1 2000000 and ~50 MiB SGR+CJK, wall-clock time to end color marker on screen, median of 5 runs each)
//   3. Multi-pane (60Hz key-to-pixel on the 5th pane/split while 4 panes/splits continuously flood a 50 MiB payload)
//   4. Continuous CPU peak & mean collection for Ghostty and Sigo process trees (including renderer and GPU processes)
//
// Must be run in a terminal granted Screen & System Audio Recording and Accessibility permissions:
//   node tooling/bench/terminal-compare/run-compare.ts
// Optional: --only ghostty|sigo|k2p|throughput|multipane   --out <dir>
import { execFileSync, spawn } from "node:child_process";
import { mkdirSync, rmSync } from "node:fs";
import { mkdir, writeFile } from "node:fs/promises";
import { join, resolve } from "node:path";
import { parseArgs } from "node:util";

import type { ElectronApplication, Page } from "@playwright/test";
import { z } from "zod";

import { layoutRpc } from "../../tests/core-fixture.ts";
import { launchDesktop } from "../../tests/desktop-fixture.ts";
import {
  buildBenchSpaces,
  createIsolatedCoreContext,
  runHc,
  spawnCleanShell,
} from "./bench-env.ts";
import { startCpuMonitor } from "./cpu-monitor.ts";

const DEFAULT_OUT_DIR = resolve(".scratch/terminal-compare");
const FONT_LABEL = "JetBrains Mono 14";

const displayPlacementSchema = z.object({
  name: z.string(),
  refreshHz: z.number(),
  x: z.number(),
  y: z.number(),
  width: z.number(),
  height: z.number(),
});

type DisplayPlacement = z.infer<typeof displayPlacementSchema>;

const payloadManifestSchema = z.object({
  seq: z.object({ script: z.string(), bytes: z.number() }),
  cjk: z.object({ script: z.string(), bytes: z.number() }),
  loop: z.object({ script: z.string() }),
  ptyLog: z.string(),
});

function sh(command: string, args: readonly string[], env?: NodeJS.ProcessEnv): string {
  return execFileSync(command, [...args], {
    encoding: "utf8",
    ...(env && { env }),
  }).trim();
}

function runAsync(
  command: string,
  args: readonly string[],
  env?: NodeJS.ProcessEnv,
): Promise<void> {
  return new Promise((resolvePromise, reject) => {
    const child = spawn(command, [...args], {
      stdio: "inherit",
      ...(env && { env }),
    });
    child.on("error", reject);
    child.on("close", (code) => {
      if (code === 0) resolvePromise();
      else reject(new Error(`命令退出码 ${code}: ${command} ${args.join(" ")}`));
    });
  });
}

function currentInputSource(): string {
  return sh("swift", [
    "-e",
    `import Carbon
let s = TISCopyCurrentKeyboardInputSource().takeRetainedValue()
let id = Unmanaged<CFString>.fromOpaque(TISGetInputSourceProperty(s, kTISPropertyInputSourceID)).takeUnretainedValue() as String
print(id)`,
  ]);
}

function selectInputSource(targetId: string): void {
  sh("swift", [
    "-e",
    `import Carbon
let target = CommandLine.arguments[1]
let list = TISCreateInputSourceList(nil, false).takeRetainedValue() as! [TISInputSource]
for s in list {
  guard let raw = TISGetInputSourceProperty(s, kTISPropertyInputSourceID) else { continue }
  let id = Unmanaged<CFString>.fromOpaque(raw).takeUnretainedValue() as String
  if id == target {
    TISSelectInputSource(s)
    break
  }
}`,
    targetId,
  ]);
}

function detectDisplays(): { hz120: DisplayPlacement; hz60: DisplayPlacement } {
  const swift = `
import AppKit
import CoreGraphics
import Foundation
var list: [[String: Any]] = []
for s in NSScreen.screens {
  guard let num = s.deviceDescription[NSDeviceDescriptionKey("NSScreenNumber")] as? NSNumber else { continue }
  let id = CGDirectDisplayID(num.uint32Value)
  let b = CGDisplayBounds(id)
  list.append([
    "name": s.localizedName,
    "refreshHz": s.maximumFramesPerSecond,
    "x": Int(b.origin.x),
    "y": Int(b.origin.y),
    "width": Int(b.size.width),
    "height": Int(b.size.height),
  ])
}
let data = try! JSONSerialization.data(withJSONObject: list)
print(String(data: data, encoding: .utf8)!)
`;
  const raw = sh("swift", ["-e", swift]);
  const parsed = z.array(displayPlacementSchema).safeParse(JSON.parse(raw) as unknown);
  if (!parsed.success) throw new Error(`显示器列表输出格式异常：${raw}`);
  const displays = parsed.data;
  const hz120 = displays.find((d) => d.refreshHz >= 115);
  const hz60 = displays.find((d) => d.refreshHz >= 55 && d.refreshHz <= 65);
  if (!hz120 || !hz60) {
    throw new Error(`需要同时连接 120Hz 与 60Hz 显示器，当前检测到：${JSON.stringify(displays)}`);
  }
  return { hz120, hz60 };
}

function centerOrigin(d: DisplayPlacement, w = 1200, h = 800): { x: number; y: number } {
  return {
    x: d.x + Math.max(0, Math.floor((d.width - w) / 2)),
    y: d.y + Math.max(28, Math.floor((d.height - h) / 2)),
  };
}

function ghosttyPids(): Set<number> {
  try {
    const out = sh("pgrep", ["-x", "ghostty"]);
    return new Set(
      out
        .split("\n")
        .map((line) => Number(line.trim()))
        .filter((n) => Number.isInteger(n) && n > 0),
    );
  } catch {
    // pgrep exits 1 when no Ghostty process is running; treat as an empty set.
    return new Set();
  }
}

async function launchIsolatedGhostty(attachScript: string): Promise<number> {
  const before = ghosttyPids();
  sh("open", [
    "-na",
    "/Applications/Ghostty.app",
    "--args",
    "--config-default-files=false",
    "--font-size=14",
    "--cursor-style-blink=false",
    "--background-opacity=1",
    "--window-save-state=never",
    "--confirm-close-surface=false",
    "-e",
    "/bin/sh",
    attachScript,
  ]);
  const deadline = Date.now() + 10_000;
  while (Date.now() < deadline) {
    for (const pid of ghosttyPids()) {
      if (!before.has(pid)) {
        await new Promise((r) => setTimeout(r, 1200));
        return pid;
      }
    }
    await new Promise((r) => setTimeout(r, 150));
  }
  throw new Error("启动独立 Ghostty 实例超时");
}

function sendGhosttySequence(gpid: number, steps: readonly string[]): void {
  // Use already-authorized CGEvent directly (postEvents: true) to avoid triggering extra Automation prompts from AppleScript System Events.
  const swift = `
import AppKit
import CoreGraphics
import Foundation

let pid = pid_t(CommandLine.arguments[1])!
guard let app = NSRunningApplication(processIdentifier: pid) else { exit(1) }
app.activate()
Thread.sleep(forTimeInterval: 0.35)

let asciiMap: [Character: (CGKeyCode, Bool)] = [
  "a": (0, false), "b": (11, false), "c": (8, false), "d": (2, false), "e": (14, false),
  "f": (3, false), "g": (5, false), "h": (4, false), "i": (34, false), "j": (38, false),
  "k": (40, false), "l": (37, false), "m": (46, false), "n": (45, false), "o": (31, false),
  "p": (35, false), "q": (12, false), "r": (15, false), "s": (1, false), "t": (17, false),
  "u": (32, false), "v": (9, false), "w": (13, false), "x": (7, false), "y": (16, false),
  "z": (6, false),
  "A": (0, true), "B": (11, true), "C": (8, true), "D": (2, true), "E": (14, true),
  "F": (3, true), "G": (5, true), "H": (4, true), "I": (34, true), "J": (38, true),
  "K": (40, true), "L": (37, true), "M": (46, true), "N": (45, true), "O": (31, true),
  "P": (35, true), "Q": (12, true), "R": (15, true), "S": (1, true), "T": (17, true),
  "U": (32, true), "V": (9, true), "W": (13, true), "X": (7, true), "Y": (16, true),
  "Z": (6, true),
  "0": (29, false), "1": (18, false), "2": (19, false), "3": (20, false), "4": (21, false),
  "5": (23, false), "6": (22, false), "7": (26, false), "8": (28, false), "9": (25, false),
  " ": (49, false), "-": (27, false), "_": (27, true), ".": (47, false), "/": (44, false),
]

func press(_ code: CGKeyCode, flags: CGEventFlags = []) {
  let src = CGEventSource(stateID: .hidSystemState)
  let d = CGEvent(keyboardEventSource: src, virtualKey: code, keyDown: true)
  let u = CGEvent(keyboardEventSource: src, virtualKey: code, keyDown: false)
  // Explicitly clear unused modifier flags so Shift/Cmd state does not leak into subsequent keystrokes.
  d?.flags = flags
  u?.flags = flags
  d?.post(tap: .cghidEventTap)
  u?.post(tap: .cghidEventTap)
}

for step in CommandLine.arguments.dropFirst(2) {
  if step == "@split-down" {
    press(2, flags: [.maskCommand, .maskShift])
    Thread.sleep(forTimeInterval: 0.45)
  } else if step == "@split-right" {
    press(2, flags: [.maskCommand])
    Thread.sleep(forTimeInterval: 0.4)
  } else if step == "@goto-up" {
    press(126, flags: [.maskCommand, .maskAlternate])
    Thread.sleep(forTimeInterval: 0.35)
  } else if step == "@goto-down" {
    press(125, flags: [.maskCommand, .maskAlternate])
    Thread.sleep(forTimeInterval: 0.35)
  } else if step.hasPrefix("@cmd:") {
    let text = String(step.dropFirst(5))
    for ch in text {
      if let (code, shift) = asciiMap[ch] {
        press(code, flags: shift ? [.maskShift] : [])
        Thread.sleep(forTimeInterval: 0.005)
      }
    }
    press(36)
    Thread.sleep(forTimeInterval: 0.45)
  }
}
`;
  sh("swift", ["-e", swift, String(gpid), ...steps]);
}

async function setupGhosttyFiveSplits(
  gpid: number,
  attachMainScript: string,
  attachFloodScripts: readonly string[],
): Promise<void> {
  const steps: string[] = [
    "@split-down",
    `@cmd:sh ${attachMainScript}`,
    "@goto-up",
    `@cmd:sh ${attachFloodScripts[0] ?? ""}`,
    "@split-right",
    `@cmd:sh ${attachFloodScripts[1] ?? ""}`,
    "@split-right",
    `@cmd:sh ${attachFloodScripts[2] ?? ""}`,
    "@split-right",
    `@cmd:sh ${attachFloodScripts[3] ?? ""}`,
    "@goto-down",
    "@cmd:clear",
    "@cmd:",
    "@cmd:",
    "@cmd:",
  ];
  sendGhosttySequence(gpid, steps);
  await new Promise((r) => setTimeout(r, 600));
}

async function runK2pWithCpu(options: {
  terminal: string;
  pid: number;
  roi?: string;
  appVersion?: string;
  outputJson: string;
  cpuJson: string;
  samples?: number;
}) {
  const monitor = startCpuMonitor(options.pid, 200);
  try {
    await runAsync(process.execPath, [
      "tooling/bench/key-to-pixel/cli.ts",
      "run",
      "--terminal",
      options.terminal,
      "--pid",
      String(options.pid),
      "--font",
      FONT_LABEL,
      "--samples",
      String(options.samples ?? 120),
      ...(options.roi ? ["--roi", options.roi] : []),
      ...(options.appVersion ? ["--app-version", options.appVersion] : []),
      "--output",
      options.outputJson,
    ]);
  } finally {
    const cpu = await monitor.stop();
    await mkdir(resolve(options.cpuJson, ".."), { recursive: true });
    await writeFile(options.cpuJson, `${JSON.stringify(cpu, null, 2)}\n`, "utf8");
  }
}

async function paneRoi(page: Page, paneIndex: number): Promise<string> {
  const box = await page
    .locator(".workbench-tree:not([hidden]) [data-slot=pane-card]")
    .nth(paneIndex)
    .locator(".terminal-viewport")
    .boundingBox();
  if (!box) throw new Error(`读不到窗格 ${paneIndex} 的矩形区域`);
  // Inset by 4pt to avoid the card border or rounded corners.
  const inset = 4;
  return `${Math.round(box.x + inset)},${Math.round(box.y + inset)},${Math.round(box.width - inset * 2)},${Math.round(box.height - inset * 2)}`;
}

async function main(): Promise<void> {
  const { values } = parseArgs({
    args: process.argv.slice(2),
    options: {
      out: { type: "string", default: DEFAULT_OUT_DIR },
      only: { type: "string" },
      samples: { type: "string", default: "120" },
      runs: { type: "string", default: "5" },
    },
  });

  // 1. Permission preflight and switch to ASCII English input source (avoid Chinese IME candidate popups polluting key latency and command input).
  await runAsync(process.execPath, ["tooling/bench/key-to-pixel/cli.ts", "preflight"]);
  const previousInputSource = currentInputSource();
  if (previousInputSource !== "com.apple.keylayout.ABC") {
    console.error(`临时切换输入法：${previousInputSource} → com.apple.keylayout.ABC`);
    selectInputSource("com.apple.keylayout.ABC");
  }

  const outDir = resolve(values.out);
  const k2pDir = join(outDir, "key-to-pixel", "runs");
  const tpDir = join(outDir, "throughput");
  const cpuDir = join(outDir, "cpu");
  const shotDir = join(outDir, "screenshots");
  await Promise.all([
    mkdir(k2pDir, { recursive: true }),
    mkdir(tpDir, { recursive: true }),
    mkdir(cpuDir, { recursive: true }),
    mkdir(shotDir, { recursive: true }),
  ]);

  const samples = Number(values.samples);
  const runs = Number(values.runs);
  const only = values.only;
  const runGhostty =
    !only || only === "ghostty" || only === "k2p" || only === "throughput" || only === "multipane";
  const runSigo =
    !only || only === "sigo" || only === "k2p" || only === "throughput" || only === "multipane";
  const doK2p = !only || only === "ghostty" || only === "sigo" || only === "k2p";
  const doThroughput = !only || only === "ghostty" || only === "sigo" || only === "throughput";
  const doMultipane = !only || only === "ghostty" || only === "sigo" || only === "multipane";

  const { hz120, hz60 } = detectDisplays();
  const pos120 = centerOrigin(hz120);
  const pos60 = centerOrigin(hz60);
  console.error(
    `显示器：120Hz=${hz120.name} (${pos120.x},${pos120.y}) | 60Hz=${hz60.name} (${pos60.x},${pos60.y})`,
  );

  // Use an all-lowercase directory name so typing command paths via HID does not require the Shift modifier.
  const suffix = `${Date.now().toString(36)}${Math.random().toString(36).slice(2, 6)}`;
  const root = `/tmp/sigo-cmp-${suffix}`;
  mkdirSync(join(root, "herdr-core"), { recursive: true, mode: 0o700 });
  const ctx = createIsolatedCoreContext(root);

  const payloadDir = join(root, "payloads");
  const manifestRaw = sh(process.execPath, [
    "tooling/bench/terminal-compare/throughput.ts",
    "prepare",
    "--dir",
    payloadDir,
  ]);
  const parsedManifest = payloadManifestSchema.safeParse(JSON.parse(manifestRaw) as unknown);
  if (!parsedManifest.success) throw new Error(`载荷清单格式异常：${manifestRaw}`);
  const manifest = parsedManifest.data;

  let coreStarted = false;
  let ghosttySinglePid: number | undefined;
  let ghosttyMultiPid: number | undefined;
  let sigoApp: ElectronApplication | undefined;

  try {
    runHc(ctx, ["server", "start"]);
    coreStarted = true;

    const mainAddr = spawnCleanShell(ctx, "bench-main");
    const floodAddrs = [1, 2, 3, 4].map((i) => spawnCleanShell(ctx, `bench-flood-${i}`));

    const { version } = (await layoutRpc(ctx.socket, "doc.get")).result;
    await layoutRpc(ctx.socket, "doc.set", {
      version,
      value: { spaces: buildBenchSpaces(mainAddr, floodAddrs) },
    });

    // Write Ghostty attach scripts (connecting to the same isolated core; flood commands are started uniformly by Node via hc send with real CR, matching Sigo).
    const makeAttach = async (name: string, addr: string) => {
      const p = join(root, `attach-${name}.sh`);
      const lines = [
        "#!/bin/sh",
        `export HOME="${root}"`,
        `export HC_SOCKET="${ctx.socket}"`,
        `export XDG_RUNTIME_DIR="${root}"`,
        `exec "${ctx.hc}" attach "${addr}"`,
        "",
      ];
      await writeFile(p, lines.join("\n"), { mode: 0o755 });
      return p;
    };

    const attachMain = await makeAttach("main", mainAddr);
    const attachCleanShell = join(root, "clean-shell.sh");
    await writeFile(
      attachCleanShell,
      `#!/bin/sh\nexec /usr/bin/env -i HOME="${root}" PATH="/usr/bin:/bin:/usr/sbin:/sbin" TERM=xterm-256color /bin/zsh -f\n`,
      { mode: 0o755 },
    );
    const attachFloods = await Promise.all(
      floodAddrs.map((addr, i) => makeAttach(`flood-${i + 1}`, addr)),
    );

    // ===== Part A: Ghostty 1.4.0 =====
    if (runGhostty) {
      if (doK2p || doThroughput) {
        console.error("\n=== Ghostty 1.4.0（单窗格）===");
        ghosttySinglePid = await launchIsolatedGhostty(attachMain);
        // Ghostty titlebar is ~28pt and the first prompt line is at y ~= 32..50pt; starting from y=30 captures row 0 completely while excluding the titlebar and rounded corners.
        const ghosttySingleRoi = "16,30,1168,750";

        if (doK2p) {
          sh(process.execPath, [
            "tooling/bench/terminal-compare/throughput.ts",
            "move",
            "--pid",
            String(ghosttySinglePid),
            "--move-to",
            `${pos120.x},${pos120.y}`,
            "--window",
            "1200x800",
          ]);
          await runK2pWithCpu({
            terminal: "ghostty",
            pid: ghosttySinglePid,
            roi: ghosttySingleRoi,
            samples,
            outputJson: join(k2pDir, "ghostty-120hz.json"),
            cpuJson: join(cpuDir, "ghostty-k2p-120hz.json"),
          });

          sh(process.execPath, [
            "tooling/bench/terminal-compare/throughput.ts",
            "move",
            "--pid",
            String(ghosttySinglePid),
            "--move-to",
            `${pos60.x},${pos60.y}`,
            "--window",
            "1200x800",
          ]);
          await runK2pWithCpu({
            terminal: "ghostty",
            pid: ghosttySinglePid,
            roi: ghosttySingleRoi,
            samples,
            outputJson: join(k2pDir, "ghostty-60hz.json"),
            cpuJson: join(cpuDir, "ghostty-k2p-60hz.json"),
          });
        }

        if (doThroughput) {
          await runAsync(process.execPath, [
            "tooling/bench/terminal-compare/throughput.ts",
            "run",
            "--terminal",
            "ghostty",
            "--pid",
            String(ghosttySinglePid),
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
            join(tpDir, "ghostty-seq.json"),
          ]);

          await runAsync(process.execPath, [
            "tooling/bench/terminal-compare/throughput.ts",
            "run",
            "--terminal",
            "ghostty",
            "--pid",
            String(ghosttySinglePid),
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
            join(tpDir, "ghostty-cjk.json"),
          ]);
        }

        try {
          process.kill(ghosttySinglePid, "SIGTERM");
        } catch {
          // Already exited.
        }
        ghosttySinglePid = undefined;
        await new Promise((r) => setTimeout(r, 800));
      }

      if (doMultipane) {
        console.error("\n=== Ghostty 1.4.0（4+1 多窗格 60Hz）===");
        ghosttyMultiPid = await launchIsolatedGhostty(attachCleanShell);
        sh(process.execPath, [
          "tooling/bench/terminal-compare/throughput.ts",
          "move",
          "--pid",
          String(ghosttyMultiPid),
          "--move-to",
          `${pos60.x},${pos60.y}`,
          "--window",
          "1200x800",
        ]);
        await setupGhosttyFiveSplits(ghosttyMultiPid, attachMain, attachFloods);
        // Start loop payloads on the 4 flooding terminals uniformly via Node hc send (matching Sigo).
        for (const addr of floodAddrs) {
          runHc(ctx, ["send", addr, `sh ${manifest.loop.script}\r`]);
        }
        await new Promise((r) => setTimeout(r, 1500));
        sh("screencapture", [
          "-x",
          "-R",
          `${pos60.x},${pos60.y},1200,800`,
          join(shotDir, "ghostty-multipane.png"),
        ]);

        await runK2pWithCpu({
          terminal: "ghostty-multipane",
          pid: ghosttyMultiPid,
          samples,
          roi: "20,450,1160,320",
          outputJson: join(k2pDir, "ghostty-multipane-60hz.json"),
          cpuJson: join(cpuDir, "ghostty-multipane-60hz.json"),
        });

        for (const addr of floodAddrs) {
          runHc(ctx, ["send", addr, "\x03"]);
        }
        try {
          process.kill(ghosttyMultiPid, "SIGTERM");
        } catch {
          // Already exited.
        }
        ghosttyMultiPid = undefined;
        await new Promise((r) => setTimeout(r, 800));
      }
    }

    // ===== Part B: Sigo Desktop =====
    if (runSigo) {
      console.error("\n=== Sigo 桌面（隔离 core，单窗格 & 4+1 多窗格）===");
      sigoApp = await launchDesktop(root, undefined, { env: { HC_SOCKET: ctx.socket } });
      const page = await sigoApp.firstWindow({ timeout: 15_000 });
      const sigoPid = await sigoApp.evaluate(() => process.pid);

      const moveSigo = async (pos: { x: number; y: number }) => {
        await sigoApp!.evaluate(
          ({ BrowserWindow }, bounds) => {
            const win = BrowserWindow.getAllWindows()[0];
            win?.setBounds(bounds);
            win?.show();
            win?.focus();
          },
          { x: pos.x, y: pos.y, width: 1200, height: 800 },
        );
        await page.waitForTimeout(600);
      };

      await page.locator('[data-space-id="bench-single"]').click();
      await page.waitForSelector(
        ".workbench-tree:not([hidden]) [data-slot=pane-card] .terminal-viewport",
        {
          timeout: 15_000,
        },
      );
      runHc(ctx, ["send", mainAddr, "clear\r\n\n\n"]);
      await page.waitForTimeout(600);

      if (doK2p) {
        await moveSigo(pos120);
        await page
          .locator(".workbench-tree:not([hidden]) [data-slot=pane-card] .terminal-viewport")
          .first()
          .click();
        await page.waitForTimeout(300);
        const roi120 = await paneRoi(page, 0);
        await runK2pWithCpu({
          terminal: "sigo",
          pid: sigoPid,
          samples,
          roi: roi120,
          outputJson: join(k2pDir, "sigo-120hz.json"),
          cpuJson: join(cpuDir, "sigo-k2p-120hz.json"),
        });

        await moveSigo(pos60);
        await page
          .locator(".workbench-tree:not([hidden]) [data-slot=pane-card] .terminal-viewport")
          .first()
          .click();
        await page.waitForTimeout(300);
        const roi60 = await paneRoi(page, 0);
        await runK2pWithCpu({
          terminal: "sigo",
          pid: sigoPid,
          samples,
          roi: roi60,
          outputJson: join(k2pDir, "sigo-60hz.json"),
          cpuJson: join(cpuDir, "sigo-k2p-60hz.json"),
        });
      }

      if (doThroughput) {
        await moveSigo(pos120);
        await page
          .locator(".workbench-tree:not([hidden]) [data-slot=pane-card] .terminal-viewport")
          .first()
          .click();
        await page.waitForTimeout(300);
        const roi = await paneRoi(page, 0);

        await runAsync(process.execPath, [
          "tooling/bench/terminal-compare/throughput.ts",
          "run",
          "--terminal",
          "sigo",
          "--pid",
          String(sigoPid),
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
          "--roi",
          roi,
          "--output",
          join(tpDir, "sigo-seq.json"),
        ]);

        await runAsync(process.execPath, [
          "tooling/bench/terminal-compare/throughput.ts",
          "run",
          "--terminal",
          "sigo",
          "--pid",
          String(sigoPid),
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
          "--roi",
          roi,
          "--output",
          join(tpDir, "sigo-cjk.json"),
        ]);
      }

      if (doMultipane) {
        await page.locator('[data-space-id="bench-five"]').click();
        await page
          .locator(".workbench-tree:not([hidden]) [data-slot=pane-card]")
          .nth(4)
          .locator(".terminal-viewport")
          .waitFor({ state: "visible", timeout: 15_000 });
        await moveSigo(pos60);

        // Start the 4 flooding panes.
        for (const addr of floodAddrs) {
          runHc(ctx, ["send", addr, `sh ${manifest.loop.script}\r`]);
        }
        await page.waitForTimeout(1200);

        const fifth = page
          .locator(".workbench-tree:not([hidden]) [data-slot=pane-card]")
          .nth(4)
          .locator(".terminal-viewport");
        await fifth.click();
        await page.waitForTimeout(300);
        const fifthRoi = await paneRoi(page, 4);
        sh("screencapture", [
          "-x",
          "-R",
          `${pos60.x},${pos60.y},1200,800`,
          join(shotDir, "sigo-multipane.png"),
        ]);

        await runK2pWithCpu({
          terminal: "sigo-multipane",
          pid: sigoPid,
          samples,
          roi: fifthRoi,
          appVersion: `git ${sh("git", ["rev-parse", "--short", "HEAD"])}`,
          outputJson: join(k2pDir, "sigo-multipane-60hz.json"),
          cpuJson: join(cpuDir, "sigo-multipane-60hz.json"),
        });

        for (const addr of floodAddrs) {
          runHc(ctx, ["send", addr, "\x03"]);
        }
      }
    }

    // Generate official key-to-pixel report.
    await runAsync(process.execPath, [
      "tooling/bench/key-to-pixel/cli.ts",
      "report",
      "--runs",
      k2pDir,
      "--output",
      join(outDir, "key-to-pixel", "report.md"),
    ]);

    console.error(`\n全部测量完成！原始数据与报告位于：${outDir}`);
  } finally {
    if (ghosttySinglePid) {
      try {
        process.kill(ghosttySinglePid, "SIGTERM");
      } catch {
        // Already exited.
      }
    }
    if (ghosttyMultiPid) {
      try {
        process.kill(ghosttyMultiPid, "SIGTERM");
      } catch {
        // Already exited.
      }
    }
    await sigoApp?.close().catch(() => undefined);
    if (coreStarted) {
      try {
        runHc(ctx, ["server", "stop"]);
      } catch {
        // Isolated core already exited.
      }
    }
    if (previousInputSource && previousInputSource !== "com.apple.keylayout.ABC") {
      try {
        selectInputSource(previousInputSource);
        console.error(`已恢复原输入法：${previousInputSource}`);
      } catch {
        // Do not block cleanup if restoring the input source fails.
      }
    }
    rmSync(root, { recursive: true, force: true });
  }
}

await main();

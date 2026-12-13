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
import { mkdirSync, rmSync } from "node:fs";
import { mkdir, writeFile } from "node:fs/promises";
import { join, resolve } from "node:path";
import { parseArgs } from "node:util";

import { layoutRpc } from "../../tests/core-fixture.ts";
import {
  buildBenchSpaces,
  createIsolatedCoreContext,
  runHc,
  spawnCleanShell,
} from "./bench-env.ts";
import {
  centerOrigin,
  currentInputSource,
  detectDisplays,
  selectInputSource,
} from "./run-compare/displays.ts";
import { runGhosttySuite } from "./run-compare/ghostty-suite.ts";
import { payloadManifestSchema } from "./run-compare/manifest.ts";
import { runAsync, sh } from "./run-compare/process.ts";
import { runSigoSuite } from "./run-compare/sigo-suite.ts";

const DEFAULT_OUT_DIR = resolve(".scratch/terminal-compare");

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

    const suiteParams = {
      ctx,
      root,
      pos120,
      pos60,
      k2pDir,
      tpDir,
      cpuDir,
      shotDir,
      manifest,
      samples,
      runs,
      doK2p,
      doThroughput,
      doMultipane,
      floodAddrs,
    };

    // ===== Part A: Ghostty 1.4.0 =====
    if (runGhostty) {
      await runGhosttySuite({
        ...suiteParams,
        attachMain,
        attachCleanShell,
        attachFloods,
      });
    }

    // ===== Part B: Sigo Desktop =====
    if (runSigo) {
      await runSigoSuite({ ...suiteParams, mainAddr });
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

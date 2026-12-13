// Stage probe for Sigo desktop against a real isolated core (SIGO-318):
// Without modifying Sigo production code, observes the real Electron desktop renderer via Playwright page.addInitScript:
// - GPUQueue.prototype.submit and onSubmittedWorkDone() (recording main-thread submission and GPU completion latency)
// - requestAnimationFrame frame intervals, keydown -> next rAF, and PerformanceObserver longtask
// - Process-tree CPU (total / renderer / GPU process)
//
// Usage:
//   node tooling/bench/terminal-compare/electron-stage-probe.ts              # Default 120Hz primary display full suite
//   node tooling/bench/terminal-compare/electron-stage-probe.ts --hz 60      # Switch to 60Hz external display for single-key & multi-pane stages
import { mkdirSync, mkdtempSync, rmSync } from "node:fs";
import { chmod, mkdir, writeFile } from "node:fs/promises";
import { join, resolve } from "node:path";
import { parseArgs } from "node:util";

import type { ElectronApplication } from "@playwright/test";

import { layoutRpc } from "../../tests/core-fixture.ts";
import { launchDesktop } from "../../tests/desktop-fixture.ts";
import { summarizeLatencies } from "../key-to-pixel/stats.ts";
import {
  buildBenchSpaces,
  createIsolatedCoreContext,
  runHc,
  SEQ_2M_BYTES,
  spawnCleanShell,
} from "./bench-env.ts";
import { startCpuMonitor } from "./cpu-monitor.ts";
import { DEFAULT_CJK_SGR_BYTES, writeSgrCjkPayload } from "./payload.ts";
import {
  installStageProbe,
  measureRafIntervals,
  readProbe,
  resetProbe,
  waitForPaneReady,
} from "./stage-probe/page.ts";
import { measureSingleKeyStages } from "./stage-probe/single-key.ts";
import { measureSingleThroughputStages } from "./stage-probe/throughput.ts";
import { positionWindowByHz } from "./stage-probe/window.ts";

const OUT_DIR = resolve(".scratch/terminal-compare");

async function main() {
  const { values } = parseArgs({
    args: process.argv.slice(2),
    options: {
      hz: { type: "string", default: "120" },
      "skip-throughput": { type: "boolean", default: false },
      output: { type: "string" },
    },
  });
  const targetHz = Number(values.hz);
  const skipThroughput = values["skip-throughput"] || targetHz <= 65;

  const root = mkdtempSync("/tmp/sigo-stage-");
  mkdirSync(join(root, "herdr-core"), { mode: 0o700 });
  const ctx = createIsolatedCoreContext(root);

  const payloadDir = join(OUT_DIR, "payloads");
  await mkdir(payloadDir, { recursive: true });
  const cjkPath = join(payloadDir, "sgr-cjk-50mb.txt");
  const meta = await writeSgrCjkPayload(cjkPath, DEFAULT_CJK_SGR_BYTES);
  const ptyLogPath = join(root, "pty-done.log");
  const seqScript = join(root, "run-seq.sh");
  const cjkScript = join(root, "run-cjk.sh");
  const loopScript = join(root, "loop-cjk.sh");

  const makeRunner = (body: string) =>
    [
      "#!/bin/sh",
      `flag="$1"`,
      `t0=$(python3 -c 'import time; print(time.time_ns())')`,
      body,
      `t1=$(python3 -c 'import time; print(time.time_ns())')`,
      `python3 -c "print(f'{($t1-$t0)/1e6:.2f}')" >> "${ptyLogPath}"`,
      `printf 'done\\n' > "$flag"`,
      "",
    ].join("\n");

  await writeFile(seqScript, makeRunner("seq 1 2000000"), "utf8");
  await writeFile(cjkScript, makeRunner(`cat "${cjkPath}"`), "utf8");
  await writeFile(loopScript, `#!/bin/sh\nwhile :; do cat "${cjkPath}"; done\n`, "utf8");
  await Promise.all([chmod(seqScript, 0o755), chmod(cjkScript, 0o755), chmod(loopScript, 0o755)]);

  let coreStarted = false;
  let app: ElectronApplication | undefined;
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

    app = await launchDesktop(root, undefined, { env: { HC_SOCKET: ctx.socket } });
    const page = await app.firstWindow({ timeout: 15_000 });
    await installStageProbe(page);
    await page.reload();

    const electronPid = await app.evaluate(() => process.pid);
    const display = await positionWindowByHz(app, targetHz);
    await page.waitForTimeout(800);

    await page.locator('[data-space-id="bench-single"]').click();
    await waitForPaneReady(page, 0);
    await page.waitForTimeout(500);

    console.error(
      `单窗格按键分段计时（${display.frequency}Hz，keydown -> GPU submit -> GPU done -> rAF）…`,
    );
    const singleKey = await measureSingleKeyStages(page, 60);

    const singleSeq = skipThroughput
      ? undefined
      : await measureSingleThroughputStages(
          page,
          seqScript,
          ptyLogPath,
          SEQ_2M_BYTES,
          5,
          electronPid,
        );
    const singleCjk = skipThroughput
      ? undefined
      : await measureSingleThroughputStages(
          page,
          cjkScript,
          ptyLogPath,
          meta.bytes,
          5,
          electronPid,
        );

    console.error(
      `4+1 五窗格刷屏期间主线程帧间隔、GPU 提交、longtask 与 CPU（${display.frequency}Hz）…`,
    );
    await page.locator('[data-space-id="bench-five"]').click();
    await waitForPaneReady(page, 4);
    await page.waitForTimeout(500);

    const fifthBox = await page
      .locator(".workbench-tree:not([hidden]) [data-slot=pane-card]")
      .nth(4)
      .locator(".terminal-viewport")
      .boundingBox();

    for (const addr of floodAddrs) runHc(ctx, ["send", addr, `sh ${loopScript}\r`]);
    await page.waitForTimeout(1000);
    await resetProbe(page);

    const fiveMonitor = startCpuMonitor(electronPid, 200);
    const fiveRaf = await measureRafIntervals(page, 5000);
    const { submits: fiveSubmits, longTasks: fiveLongTasks } = await readProbe(page);
    const fiveCpu = await fiveMonitor.stop();

    for (const addr of floodAddrs) runHc(ctx, ["send", addr, "\x03"]);

    const fiveGpuMs = fiveSubmits.flatMap((s) => (s.gpuMs !== undefined ? [s.gpuMs] : []));
    const fiveSubmitCallMs = fiveSubmits.map((s) => s.submitCallMs);

    const report = {
      measuredAt: new Date().toISOString(),
      display,
      electronPid,
      fifthPaneBox: fifthBox,
      singleKey,
      ...(singleSeq && { singleSeq }),
      ...(singleCjk && { singleCjk }),
      fivePaneFlood: {
        durationMs: 5000,
        submitCount: fiveSubmits.length,
        submitsPerSec: fiveSubmits.length / 5,
        submitCallCpuMs: fiveSubmitCallMs.length ? summarizeLatencies(fiveSubmitCallMs) : undefined,
        gpuWorkMs: fiveGpuMs.length ? summarizeLatencies(fiveGpuMs) : undefined,
        raf: {
          ...summarizeLatencies(fiveRaf.intervals),
          longFramesOver16: fiveRaf.longFramesOver16,
          longFramesOver33: fiveRaf.longFramesOver33,
        },
        longTaskCount: fiveLongTasks.length,
        longTaskTotalMs: fiveLongTasks.reduce((acc, item) => acc + item.duration, 0),
        longTaskMaxMs: fiveLongTasks.reduce((m, item) => Math.max(m, item.duration), 0),
        cpu: { total: fiveCpu.total, renderer: fiveCpu.renderer, gpu: fiveCpu.gpu },
      },
    };

    const output =
      values.output ??
      join(OUT_DIR, targetHz <= 65 ? "electron-stage-60hz.json" : "electron-stage-probe.json");
    await writeFile(output, `${JSON.stringify(report, null, 2)}\n`, "utf8");
    console.log(JSON.stringify(report, null, 2));
  } finally {
    await app?.close().catch(() => {
      // Ignore if the Electron process has already exited.
    });
    if (coreStarted) {
      try {
        runHc(ctx, ["server", "stop"]);
      } catch {
        // Isolated core already exited.
      }
    }
    rmSync(root, { recursive: true, force: true });
  }
}

await main();

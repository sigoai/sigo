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
import { chmod, mkdir, readFile, writeFile } from "node:fs/promises";
import { join, resolve } from "node:path";
import { parseArgs } from "node:util";

import type { ElectronApplication, Page } from "@playwright/test";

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
import { summarizeThroughputRuns } from "./detect-throughput.ts";
import { DEFAULT_CJK_SGR_BYTES, writeSgrCjkPayload } from "./payload.ts";

const OUT_DIR = resolve(".scratch/terminal-compare");

interface SubmitRecord {
  readonly at: number;
  readonly submitCallMs: number;
  gpuDoneAt?: number;
  gpuMs?: number;
}

interface ProbeWindow {
  __sigoStageProbe?: {
    submits: SubmitRecord[];
    longTasks: { at: number; duration: number }[];
    reset(): void;
  };
}

async function installStageProbe(page: Page) {
  await page.addInitScript(() => {
    const state = {
      submits: [] as SubmitRecord[],
      longTasks: [] as { at: number; duration: number }[],
      reset() {
        this.submits.length = 0;
        this.longTasks.length = 0;
      },
    };
    (window as unknown as ProbeWindow).__sigoStageProbe = state;

    const proto = (globalThis as unknown as { GPUQueue?: { prototype: GPUQueue } }).GPUQueue
      ?.prototype;
    if (proto) {
      // oxlint-disable-next-line typescript/unbound-method -- save original method and bind this explicitly via Reflect.apply
      const origSubmit = proto.submit;
      proto.submit = function (commandBuffers) {
        const at = performance.now();
        Reflect.apply(origSubmit, this, [commandBuffers]);
        const submitCallMs = performance.now() - at;
        const rec: SubmitRecord = { at, submitCallMs };
        state.submits.push(rec);
        if (state.submits.length > 20_000) state.submits.splice(0, 5000);
        void this.onSubmittedWorkDone().then(() => {
          rec.gpuDoneAt = performance.now();
          rec.gpuMs = rec.gpuDoneAt - at;
        });
      };
    }

    if (typeof PerformanceObserver !== "undefined") {
      try {
        const observer = new PerformanceObserver((list) => {
          for (const entry of list.getEntries()) {
            state.longTasks.push({ at: entry.startTime, duration: entry.duration });
          }
        });
        observer.observe({ entryTypes: ["longtask"] });
      } catch {
        // Skip when the environment does not support longtask.
      }
    }
  });
}

async function waitForPaneReady(page: Page, paneIndex = 0) {
  await page.waitForSelector(".workbench-tree:not([hidden]) [data-slot=pane-card]", {
    timeout: 15_000,
  });
  const card = page.locator(".workbench-tree:not([hidden]) [data-slot=pane-card]").nth(paneIndex);
  await card.locator(".terminal-viewport").waitFor({ state: "visible", timeout: 15_000 });
  return card;
}

async function measureRafIntervals(page: Page, durationMs: number) {
  return page.evaluate((ms) => {
    return new Promise<{ intervals: number[]; longFramesOver16: number; longFramesOver33: number }>(
      (resolvePromise) => {
        const intervals: number[] = [];
        let last = performance.now();
        const endAt = last + ms;
        const step = (now: number) => {
          intervals.push(now - last);
          last = now;
          if (now < endAt) requestAnimationFrame(step);
          else {
            resolvePromise({
              intervals,
              longFramesOver16: intervals.filter((v) => v > 16.7).length,
              longFramesOver33: intervals.filter((v) => v > 33.3).length,
            });
          }
        };
        requestAnimationFrame((t) => {
          last = t;
          requestAnimationFrame(step);
        });
      },
    );
  }, durationMs);
}

async function readProbe(page: Page) {
  return page.evaluate(() => {
    const probe = (window as unknown as ProbeWindow).__sigoStageProbe;
    return {
      submits: probe ? [...probe.submits] : [],
      longTasks: probe ? [...probe.longTasks] : [],
    };
  });
}

async function resetProbe(page: Page) {
  await page.evaluate(() => {
    (window as unknown as ProbeWindow).__sigoStageProbe?.reset();
  });
}

/** Measure single-pane key latency: keydown -> first GPUQueue.submit -> onSubmittedWorkDone() -> next rAF. */
async function measureSingleKeyStages(page: Page, samples = 60) {
  const card = await waitForPaneReady(page, 0);
  await card.locator(".terminal-viewport").click();
  await page.waitForTimeout(250);
  await page.keyboard.type("clear");
  await page.keyboard.press("Enter");
  await page.waitForTimeout(400);

  const toSubmitMs: number[] = [];
  const gpuWaitMs: number[] = [];
  const totalToGpuDoneMs: number[] = [];
  const toNextRafMs: number[] = [];
  const submitCallMs: number[] = [];

  const cdp = await page.context().newCDPSession(page);
  try {
    for (let i = 0; i < samples; i += 1) {
      await resetProbe(page);
      const t0 = await page.evaluate(() => performance.now());
      await cdp.send("Input.dispatchKeyEvent", {
        type: "keyDown",
        text: "x",
        key: "x",
        code: "KeyX",
        windowsVirtualKeyCode: 88,
      });
      await cdp.send("Input.dispatchKeyEvent", {
        type: "keyUp",
        key: "x",
        code: "KeyX",
        windowsVirtualKeyCode: 88,
      });

      const deadline = Date.now() + 600;
      let first: SubmitRecord | undefined;
      while (Date.now() < deadline) {
        const { submits } = await readProbe(page);
        const found = submits.find((s) => s.at >= t0 && s.gpuDoneAt !== undefined);
        if (found) {
          first = found;
          break;
        }
        await page.waitForTimeout(4);
      }

      if (first && first.gpuDoneAt !== undefined && first.gpuMs !== undefined) {
        const rafAt = await page.evaluate(
          () => new Promise<number>((r) => requestAnimationFrame(() => r(performance.now()))),
        );
        toSubmitMs.push(first.at - t0);
        gpuWaitMs.push(first.gpuMs);
        totalToGpuDoneMs.push(first.gpuDoneAt - t0);
        toNextRafMs.push(rafAt - t0);
        submitCallMs.push(first.submitCallMs);
      }

      await page.keyboard.press("Backspace");
      await page.waitForTimeout(90);
    }
  } finally {
    await cdp.detach().catch(() => {
      // Ignore if the page or CDP session is already closed.
    });
  }

  return {
    samplesAttempted: samples,
    samplesHit: totalToGpuDoneMs.length,
    keydownToGpuSubmitMs: toSubmitMs.length ? summarizeLatencies(toSubmitMs) : undefined,
    submitCallCpuMs: submitCallMs.length ? summarizeLatencies(submitCallMs) : undefined,
    gpuWorkMs: gpuWaitMs.length ? summarizeLatencies(gpuWaitMs) : undefined,
    keydownToGpuDoneMs: totalToGpuDoneMs.length ? summarizeLatencies(totalToGpuDoneMs) : undefined,
    keydownToNextRafMs: toNextRafMs.length ? summarizeLatencies(toNextRafMs) : undefined,
  };
}

/** Poll for the flag file until the command finishes; rethrow non-ENOENT errors immediately. */
async function waitForFlagFile(flagPath: string, deadline: number): Promise<boolean> {
  while (Date.now() < deadline) {
    try {
      await readFile(flagPath, "utf8");
      return true;
    } catch (error: unknown) {
      if (!(error instanceof Error) || !("code" in error) || error.code !== "ENOENT") throw error;
      await new Promise((r) => setTimeout(r, 15));
    }
  }
  return false;
}

/** Measure single-pane throughput: command trigger -> PTY write completion vs last GPUQueue.submit + onSubmittedWorkDone completion. */
async function measureSingleThroughputStages(
  page: Page,
  scriptPath: string,
  ptyLogPath: string,
  payloadBytes: number,
  runs: number,
  electronPid: number,
) {
  const card = await waitForPaneReady(page, 0);
  await card.locator(".terminal-viewport").click();
  await page.waitForTimeout(200);
  await writeFile(ptyLogPath, "", "utf8");

  const gpuEndDurations: number[] = [];
  const ptyDurations: number[] = [];
  const submitCounts: number[] = [];
  const perFrameGpuMs: number[] = [];
  const longTaskCountList: number[] = [];
  const monitor = startCpuMonitor(electronPid, 200);

  for (let i = -1; i < runs; i += 1) {
    const doneFlag = `${ptyLogPath}.flag.${i + 2}`;
    await page.keyboard.type("clear");
    await page.keyboard.press("Enter");
    await page.waitForTimeout(300);

    await page.keyboard.type(`sh ${scriptPath} ${doneFlag}`);
    await page.waitForTimeout(120);
    await resetProbe(page);

    const t0 = await page.evaluate(() => performance.now());
    await page.keyboard.press("Enter");

    const deadline = Date.now() + 120_000;
    if (!(await waitForFlagFile(doneFlag, deadline))) {
      throw new Error(`命令执行超时：${scriptPath}`);
    }

    let lastCount = -1;
    let quietSince = Date.now();
    while (Date.now() < deadline) {
      const { submits } = await readProbe(page);
      if (submits.length !== lastCount) {
        lastCount = submits.length;
        quietSince = Date.now();
      } else if (Date.now() - quietSince >= 400) {
        break;
      }
      await page.waitForTimeout(25);
    }

    const { submits, longTasks } = await readProbe(page);
    const valid = submits.filter((s) => s.at >= t0 && s.gpuDoneAt !== undefined);
    const last = valid.at(-1);

    if (i >= 0 && last?.gpuDoneAt !== undefined) {
      gpuEndDurations.push(last.gpuDoneAt - t0);
      submitCounts.push(valid.length);
      longTaskCountList.push(longTasks.length);
      for (const s of valid) {
        if (s.gpuMs !== undefined) perFrameGpuMs.push(s.gpuMs);
      }
    }
  }

  const cpu = await monitor.stop();
  const ptyLines = (await readFile(ptyLogPath, "utf8"))
    .trim()
    .split("\n")
    .filter(Boolean)
    .map(Number)
    .slice(1);
  for (const value of ptyLines) {
    if (Number.isFinite(value)) ptyDurations.push(value);
  }

  return {
    runs,
    gpuEndDurations,
    ptyDurations,
    submitCounts,
    longTaskCounts: longTaskCountList,
    gpuEndSummary:
      gpuEndDurations.length > 0
        ? summarizeThroughputRuns(gpuEndDurations, payloadBytes)
        : undefined,
    ptySummary:
      ptyDurations.length > 0 ? summarizeThroughputRuns(ptyDurations, payloadBytes) : undefined,
    perFrameGpuMs: perFrameGpuMs.length > 0 ? summarizeLatencies(perFrameGpuMs) : undefined,
    cpu: { total: cpu.total, renderer: cpu.renderer, gpu: cpu.gpu },
  };
}

/** Position the Electron window on the display matching targetHz and resize it to 1200x800 pt. */
async function positionWindowByHz(app: ElectronApplication, targetHz: number) {
  return app.evaluate(({ BrowserWindow, screen }, hz) => {
    const win = BrowserWindow.getAllWindows()[0];
    if (!win) throw new Error("没有 Electron 窗口");
    const display =
      screen
        .getAllDisplays()
        .find((d) =>
          hz <= 65
            ? d.displayFrequency >= 55 && d.displayFrequency <= 65
            : d.displayFrequency >= 115,
        ) ?? screen.getPrimaryDisplay();
    const { x, y, width, height } = display.workArea;
    win.setBounds({
      x: x + Math.max(0, Math.floor((width - 1200) / 2)),
      y: y + Math.max(0, Math.floor((height - 800) / 2)),
      width: 1200,
      height: 800,
    });
    return {
      label: display.label,
      frequency: display.displayFrequency,
      scale: display.scaleFactor,
    };
  }, targetHz);
}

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

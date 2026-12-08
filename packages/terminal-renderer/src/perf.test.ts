// Renderer performance gate (seam 3, SIGO-182): the test terminal (wasm libghostty-vt) feeds VT output in chunks into
// the screen SAB, which the renderer reads directly (ADR-0028), measured in Chromium and WebKit:
// - Large-screen streaming (240x70, 3 colored lines per frame, full-screen scroll) per-frame cost: from Worker pulling
//   SAB rows + scene upload/submit until GPU finishes the frame (`gpuMs`); after SIGO-187 removed the legacy renderer,
//   the "faster than legacy" comparison no longer exists; measured at both 1x and 2x DPR (SIGO-184: glyphs are rasterized
//   by the Rust font stack, so 2x has 4x the atlas and pixel area);
// - Echo latency (80x24, one cell at a time): from main thread writing VT output and publishing to SAB until GPU finishes the frame;
// - P2 exit criteria (SIGO-187): 4K single pane (2x DPR, full 3840x2160 device pixels) must stay within one 120Hz frame
//   (8.33ms); four large panes (4K quadrant split, 1920x1080 device pixels each) streaming on the same device must finish
//   each batch of four panes within one 60Hz frame (16.7ms). 4K single pane is compared against baseline; four-pane batch
//   waits for GPU completion on four canvases and fluctuates several-fold when contending with other browser tests in check
//   (measured 2.5ms -> 10ms on WebKit), so it is reported without regression gating. P2 compliance is reported separately
//   (absolute values vary by machine, no hard assertion).
// - Smooth scrollback scrolling (SIGO-192): 240x70 with several hundred history lines, pixel wheel scrolling 0.37 rows per
//   step (most frames stop mid-line, crossing a line every few frames), measuring per-frame cost from view overlay push to
//   GPU completion and Worker CPU; frames changing only sub-row offset do not rebuild cells.
// Normalized by local calibration baseline and compared against perf/<browser>-<platform>.json using the SIGO-154 method:
// 2.5x threshold, 1ms slack, retry once on threshold breach.
// Wall-clock readings fluctuate with load, so excluded from `pnpm check`; run `pnpm perf` at repo root (also runs local terminal engine throughput benchmarks).
// Update baseline (repo root): SIGO_PERF=1 SIGO_PERF_UPDATE=1 pnpm exec vitest run --project terminal-renderer packages/terminal-renderer/src/perf.test.ts
import { afterEach, beforeAll, describe, expect, inject, test } from "vitest";
import { commands, page, server } from "vitest/browser";
import { z } from "zod";

import { mountPane, nextFrames, prerequisites, testHost } from "./testing/panes.ts";
import type { Pane } from "./testing/panes.ts";
import { calibrate, distribution, frame, outputLine } from "./testing/perf.ts";
import type { Distribution } from "./testing/perf.ts";

const LARGE = { cols: 240, rows: 70 } as const;
const SMALL = { cols: 80, rows: 24 } as const;
const STREAM_FRAMES = 120;
const ECHO_SAMPLES = 60;
const HIDE_CURSOR = "\x1b[2J\x1b[H\x1b[?25l";

let skip: string | undefined;
/** Streaming output: one chunk per frame (first chunk clears screen and hides cursor). */
let stream: string[] = [];
const ECHO = ["\x1b[2J\x1b[H$ ", ...Array.from({ length: ECHO_SAMPLES }, () => "a")];
/** Grid sizes for 4K single pane and quarter-4K pane (computed from measured test font cell size). */
let fullGrid = { cols: 0, rows: 0 };
let quarterGrid = { cols: 0, rows: 0 };
/** 4K screen in CSS pixels (3840x2160 device pixels at 2x DPR). */
const SCREEN_4K = { width: 1920, height: 1080 } as const;
const FRAME_120HZ_MS = 1000 / 120;
/** Cell size for 16px test font (local baseline draws 80x24 at this size). */
let probeCell = { width: 10, height: 20 };
const FRAME_60HZ_MS = 1000 / 60;
const panes: Pane[] = [];

beforeAll(async () => {
  await page.viewport(2600, 1400);
  skip = await prerequisites();
  if (skip) return;
  stream = [HIDE_CURSOR];
  let seed = 0;
  for (let index = 0; index < STREAM_FRAMES; index += 1) {
    let chunk = "";
    for (let line = 0; line < 3; line += 1) chunk += outputLine((seed += 1));
    stream.push(chunk);
  }
  // Size the grid to fill the screen using the view's measured cell size (same method as workbench viewport sizing).
  const probe = await mountPane({ ...SMALL, host: testHost() });
  const cell = probe.view.cellSize;
  probeCell = cell;
  probe.cleanup();
  fullGrid = {
    cols: Math.floor(SCREEN_4K.width / cell.width),
    rows: Math.floor(SCREEN_4K.height / cell.height),
  };
  quarterGrid = {
    cols: Math.floor(SCREEN_4K.width / 2 / cell.width),
    rows: Math.floor(SCREEN_4K.height / 2 / cell.height),
  };
});

afterEach(() => {
  for (const pane of panes.splice(0)) pane.cleanup();
});

/**
 * Run under a given DPR: both the view and renderer read `window.devicePixelRatio` on mount, so overriding it in tests
 * simulates 2x pixel volume (canvas, atlas, and rasterization at 2x) on a 1x display. Restored afterward.
 */
async function atDpr<T>(dpr: number, run: () => Promise<T>): Promise<T> {
  const own = Object.getOwnPropertyDescriptor(window, "devicePixelRatio");
  Object.defineProperty(window, "devicePixelRatio", { configurable: true, get: () => dpr });
  try {
    return await run();
  } finally {
    if (own) Object.defineProperty(window, "devicePixelRatio", own);
    else Reflect.deleteProperty(window, "devicePixelRatio");
  }
}

interface Size {
  readonly cols: number;
  readonly rows: number;
}

async function mount(size: Size) {
  const pane = await mountPane({ ...size, host: testHost() });
  panes.push(pane);
  return pane;
}

function release(pane: Pane) {
  pane.cleanup();
  panes.splice(panes.indexOf(pane), 1);
}

/** Renderer: write each chunk, wait for frame completion, and collect Worker-reported timings. */
async function streamGpu(chunks: readonly string[], size: Size = LARGE) {
  const pane = await mount(size);
  const [first = "", ...rest] = chunks;
  pane.write(first);
  await pane.settle();
  const total: number[] = [];
  const cpu: number[] = [];
  for (const chunk of rest) {
    pane.write(chunk);
    const event = await pane.settle();
    if (!event) throw new Error("新渲染器没有报耗时");
    total.push(event.gpuMs);
    cpu.push(event.applyMs + event.renderMs);
  }
  release(pane);
  return { frame: distribution(total), cpu: distribution(cpu) };
}

/**
 * Four panes on the same device streaming simultaneously: write one chunk to all four panes, wait for all four to finish
 * (same draw batch, same GPU completion), and collect total batch latency plus Worker batch duration (max across the four).
 */
async function streamFour(chunks: readonly string[], size: Size) {
  const four = await Promise.all([0, 1, 2, 3].map(() => mount(size)));
  const [first = "", ...rest] = chunks;
  for (const pane of four) pane.write(first);
  await Promise.all(four.map((pane) => pane.settle()));
  const batch: number[] = [];
  const worker: number[] = [];
  for (const chunk of rest) {
    await frame();
    const begin = performance.now();
    for (const pane of four) pane.write(chunk);
    const events = await Promise.all(four.map((pane) => pane.settle()));
    batch.push(performance.now() - begin);
    worker.push(Math.max(...events.map((event) => event?.gpuMs ?? Number.NaN)));
  }
  for (const pane of four) release(pane);
  return { batch: distribution(batch), worker: distribution(worker) };
}

/** Rows scrolled per wheel tick (non-integer so most frames stop mid-line and cross a line every 2-3 frames). */
const SCROLL_STEP_ROWS = 0.37;
const SCROLL_FRAMES = 120;

/** Smooth scrollback scrolling (SIGO-192): feed all chunks (hundreds of history lines), then scroll up frame by frame and collect Worker timings. */
async function scrollGpu(chunks: readonly string[], size: Size = LARGE) {
  const pane = await mount(size);
  for (const chunk of chunks) pane.write(chunk);
  await pane.settle();
  const canvas = pane.host.querySelector("canvas");
  if (!canvas) throw new Error("视图里没有画布");
  const step = pane.view.cellSize.height * SCROLL_STEP_ROWS;
  const total: number[] = [];
  const cpu: number[] = [];
  for (let index = 0; index < SCROLL_FRAMES; index += 1) {
    canvas.dispatchEvent(
      new WheelEvent("wheel", { deltaY: -step, deltaMode: 0, bubbles: true, cancelable: true }),
    );
    // View pushes overlay changes to the Worker on the next animation frame: wait for push, then wait for frame completion.
    await nextFrames(1);
    const event = await pane.settle();
    if (!event) throw new Error("新渲染器没有报耗时");
    total.push(event.gpuMs);
    cpu.push(event.applyMs + event.renderMs);
  }
  if (pane.view.getScroll().offset < 30) throw new Error("历史不够长，滚动没走起来");
  release(pane);
  return { frame: distribution(total), cpu: distribution(cpu) };
}

/** Echo latency: main thread writes one cell and publishes to SAB -> renderer finishes GPU work for that frame. */
async function echoGpu(chunks: readonly string[]) {
  const pane = await mount(SMALL);
  const [first = "", ...rest] = chunks;
  pane.write(first);
  await pane.settle();
  const latency: number[] = [];
  for (const chunk of rest) {
    await frame();
    const begin = performance.now();
    pane.write(chunk);
    await pane.settle();
    latency.push(performance.now() - begin);
  }
  release(pane);
  return { latency: distribution(latency) };
}

interface Report {
  readonly browser: string;
  readonly platform: string;
  readonly unitMs: number;
  /** Renderer 240x70 streaming (1x DPR): total frame duration (to GPU done) and Worker CPU time. */
  readonly gpuStreamingLarge: { frame: Distribution; cpu: Distribution };
  /** Same as above at 2x DPR. */
  readonly gpuStreamingLarge2x: { frame: Distribution; cpu: Distribution };
  /** Renderer 80x24 echo: from output write to GPU completion. */
  readonly gpuEcho: { latency: Distribution };
  /** P2: 4K single pane (2x DPR) streaming total frame duration and Worker CPU time. */
  readonly gpuStreaming4k: { frame: Distribution; cpu: Distribution };
  /**
   * P2: four quarter-4K panes (2x DPR) streaming concurrently on one device. `worker`: time for one draw batch to finish
   * all four panes through GPU completion (used for 60fps check); `batch`: main-thread write to all four done, including Worker vsync wait (reference only).
   */
  readonly gpuStreamingFour: { batch: Distribution; worker: Distribution };
  /** 240x70 smooth scrollback scrolling (1x DPR, SIGO-192): total frame duration (to GPU done) and Worker CPU time. */
  readonly gpuScrollback: { frame: Distribution; cpu: Distribution };
  readonly grids: { full: Size; quarter: Size };
}

/** Measure local calibration baseline at 1x DPR (consistent with SIGO-182 baseline). */
function atDpr1<T>(run: () => T): T {
  const own = Object.getOwnPropertyDescriptor(window, "devicePixelRatio");
  Object.defineProperty(window, "devicePixelRatio", { configurable: true, get: () => 1 });
  try {
    return run();
  } finally {
    if (own) Object.defineProperty(window, "devicePixelRatio", own);
    else Reflect.deleteProperty(window, "devicePixelRatio");
  }
}

async function measure(): Promise<Report> {
  const before = atDpr1(() => calibrate(probeCell));
  const gpu = await atDpr(1, () => streamGpu(stream));
  const gpu2x = await atDpr(2, () => streamGpu(stream));
  const echo = await atDpr(1, () => echoGpu(ECHO));
  const full = await atDpr(2, () => streamGpu(stream, fullGrid));
  const four = await atDpr(2, () => streamFour(stream, quarterGrid));
  const scrollback = await atDpr(1, () => scrollGpu(stream));
  const unitMs = Math.round(((before + atDpr1(() => calibrate(probeCell))) / 2) * 1000) / 1000;
  return {
    browser: server.browser,
    platform: server.platform,
    unitMs,
    gpuStreamingLarge: gpu,
    gpuStreamingLarge2x: gpu2x,
    gpuEcho: echo,
    gpuStreaming4k: full,
    gpuStreamingFour: four,
    gpuScrollback: scrollback,
    grids: { full: fullGrid, quarter: quarterGrid },
  };
}

/** P2 exit criteria verdict (for reporting): p95 within one frame budget means no dropped frames. */
function p2Verdict(report: Report) {
  const verdict = (name: string, value: number, limit: number) =>
    `${name} p95 ${value.toFixed(2)}ms（一帧 ${limit.toFixed(2)}ms）${value <= limit ? "达标" : "未达标"}`;
  return [
    verdict("240×70 单窗格 120Hz", report.gpuStreamingLarge.frame.p95, FRAME_120HZ_MS),
    verdict("240×70 单窗格 2x 120Hz", report.gpuStreamingLarge2x.frame.p95, FRAME_120HZ_MS),
    verdict(
      `4K 单窗格 ${report.grids.full.cols}×${report.grids.full.rows} 120Hz`,
      report.gpuStreaming4k.frame.p95,
      FRAME_120HZ_MS,
    ),
    // Draw cost of a batch of four panes (Worker draw start to GPU completion); main-thread batch includes vsync wait, reference only.
    verdict(
      `四窗格 4×${report.grids.quarter.cols}×${report.grids.quarter.rows} 60Hz`,
      report.gpuStreamingFour.worker.p95,
      FRAME_60HZ_MS,
    ),
  ];
}

const GATED: Record<string, (report: Baseline) => number> = {
  "新渲染器大屏流式每帧总耗时（均值）": (report) => report.gpuStreamingLarge.frame.mean,
  "新渲染器大屏流式每帧 Worker CPU（均值）": (report) => report.gpuStreamingLarge.cpu.mean,
  "新渲染器大屏流式每帧总耗时（2x DPR，均值）": (report) => report.gpuStreamingLarge2x.frame.mean,
  "新渲染器大屏流式每帧 Worker CPU（2x DPR，均值）": (report) =>
    report.gpuStreamingLarge2x.cpu.mean,
  "新渲染器回显延迟（均值）": (report) => report.gpuEcho.latency.mean,
  "新渲染器 4K 单窗格每帧总耗时（均值）": (report) => report.gpuStreaming4k.frame.mean,
  "新渲染器回看平滑滚动每帧总耗时（均值）": (report) => report.gpuScrollback.frame.mean,
  "新渲染器回看平滑滚动每帧 Worker CPU（均值）": (report) => report.gpuScrollback.cpu.mean,
};
const RELATIVE_LIMIT = 2.5;
const ABSOLUTE_SLACK_MS = 1;

const mean = z.object({ mean: z.number().nonnegative() });
const baselineSchema = z.object({
  unitMs: z.number().positive(),
  gpuStreamingLarge: z.object({ frame: mean, cpu: mean }),
  gpuStreamingLarge2x: z.object({ frame: mean, cpu: mean }),
  gpuEcho: z.object({ latency: mean }),
  gpuStreaming4k: z.object({ frame: mean, cpu: mean }),
  gpuScrollback: z.object({ frame: mean, cpu: mean }),
});
type Baseline = z.infer<typeof baselineSchema>;

const baselinePath = () => `perf/${server.browser}-${server.platform}.json`;

async function readBaseline(): Promise<Baseline | undefined> {
  let text: string;
  try {
    text = await commands.readFile(baselinePath());
  } catch {
    return undefined;
  }
  return baselineSchema.parse(JSON.parse(text));
}

function regressions(current: Report, baseline: Baseline): Map<string, string> {
  const failures = new Map<string, string>();
  for (const [name, pick] of Object.entries(GATED)) {
    const expected = (pick(baseline) / baseline.unitMs) * current.unitMs;
    const actual = pick(current);
    const ratio = actual / expected;
    if (ratio > RELATIVE_LIMIT && actual - expected > ABSOLUTE_SLACK_MS) {
      failures.set(
        name,
        `${name}：${actual.toFixed(2)}ms，按基线折算应约 ${expected.toFixed(2)}ms（${ratio.toFixed(2)} 倍，阈值 ${RELATIVE_LIMIT} 倍）`,
      );
    }
  }
  return failures;
}

describe("渲染器性能基线", () => {
  test("渲染器每帧耗时回退不超过阈值，报告 P2 实测", { timeout: 480_000 }, async (context) => {
    if (skip) return context.skip(skip);
    const report = await measure();
    console.log(`[perf] ${JSON.stringify(report)}`);
    console.log(`[perf] P2 ${server.browser}：${p2Verdict(report).join("；")}`);
    // When SIGO_EVIDENCE_DIR is set, write the full report and P2 verdict to disk for evidence.
    const evidence = inject("evidenceDir");
    if (evidence)
      await commands.writeFile(
        `${evidence}/perf-${server.browser}-${server.platform}.json`,
        `${JSON.stringify({ ...report, p2: p2Verdict(report) }, null, 2)}\n`,
      );

    if (inject("perfUpdate")) {
      await commands.writeFile(baselinePath(), `${JSON.stringify(report, null, 2)}\n`);
      return;
    }
    const baseline = await readBaseline();
    if (!baseline) {
      // First run on a new platform: report without comparing when baseline is missing (CI Linux baseline must be generated on that platform; see evidence "deviation").
      console.warn(`[perf] 缺少基线 ${baselinePath()}：用 SIGO_PERF_UPDATE=1 在该平台上生成`);
      return;
    }
    const first = regressions(report, baseline);
    if (first.size === 0) return;
    const retry = await measure();
    console.log(`[perf] 重测 ${JSON.stringify(retry)}`);
    const second = regressions(retry, baseline);
    expect([...second].filter(([name]) => first.has(name)).map(([, message]) => message)).toEqual(
      [],
    );
  });
});

// Renderer per-frame work regression gate (SIGO-307): asserts by operation and frame counts without wall-clock checks, running in `pnpm check` and CI.
// It needs a hardware GPU (SIGO-358): every counted frame is still produced by the browser, and on GPU-less machines Chromium runs WebGL2 on
// SwiftShader, where a 240x70 frame blocks the main thread for seconds (rAF, timers, and the screen SAB wakeup all wait behind it). The counts stay
// correct there but the suite cannot finish, so CI runs it on the macOS `renderer-gpu` job and the GPU-less Linux `check` job excludes it
// (SIGO_RENDERER_NO_GPU=1, see vitest.config.ts).
// Wall-clock per-frame baselines (perf.test.ts) fluctuate with machine load and GPU contention and run only locally via `pnpm perf`;
// per-frame regressions come from doing extra work per frame, which we count directly here:
// - Streaming output: each output chunk draws exactly one frame and pulls from the screen SAB once (only when the frame number changes);
// - Smooth scrollback: only updates sub-row translation while the screen SAB is unchanged, so scrolling frames perform zero SAB pulls (no cell rebuilds);
// - Four panes streaming together: each pane draws one frame and pulls once per chunk.
// See SIGO-307 evidence for an intentional regression demo: ignoring `screenChanged` in `pullContent` pulls every frame and fails the scroll test.
import { afterEach, beforeAll, describe, expect, inject, test } from "vitest";
import { page } from "vitest/browser";

import { mountPane, nextFrames, prerequisites, testHost } from "./testing/panes.ts";
import type { Pane } from "./testing/panes.ts";
import { outputLine } from "./testing/perf.ts";

const LARGE = { cols: 240, rows: 70 } as const;
const SMALL = { cols: 80, rows: 24 } as const;
const STREAM_CHUNKS = 40;
const SCROLL_FRAMES = 40;
/** Rows scrolled per wheel step (non-integer so most frames land between two rows). */
const SCROLL_STEP_ROWS = 0.37;
const HIDE_CURSOR = "\x1b[2J\x1b[H\x1b[?25l";

let skip: string | undefined;
let stream: string[] = [];
const panes: Pane[] = [];

beforeAll(async () => {
  await page.viewport(2600, 1400);
  skip = await prerequisites();
  // This suite is the CI renderer per-frame work gate: skipping on CI when no backend is available would silently drop the gate, so fail directly.
  if (skip && inject("ci")) throw new Error(`CI 上渲染器每帧工作量门禁跑不起来：${skip}`);
  // A CI job that lands on a software rasterizer cannot produce these frames in time: fail with the cause instead of a test timeout.
  const software = softwareRasterizer();
  if (software && inject("ci"))
    throw new Error(
      `Renderer frame budget gate needs a hardware GPU, got ${software}; run it on the renderer-gpu job.`,
    );
  let seed = 0;
  stream = Array.from({ length: STREAM_CHUNKS }, () => {
    let chunk = "";
    for (let line = 0; line < 3; line += 1) chunk += outputLine((seed += 1));
    return chunk;
  });
});

/** Name of the WebGL2 software rasterizer (SwiftShader) when the browser has no hardware GPU; undefined on a hardware GPU. */
function softwareRasterizer(): string | undefined {
  const gl = document.createElement("canvas").getContext("webgl2");
  if (!gl) return undefined;
  const info = gl.getExtension("WEBGL_debug_renderer_info");
  const name = info ? String(gl.getParameter(info.UNMASKED_RENDERER_WEBGL)) : "";
  gl.getExtension("WEBGL_lose_context")?.loseContext();
  return /swiftshader|llvmpipe|softpipe/i.test(name) ? name : undefined;
}

afterEach(() => {
  for (const pane of panes.splice(0)) pane.cleanup();
});

async function mount(size: { cols: number; rows: number }) {
  const pane = await mountPane({ ...size, host: testHost() });
  panes.push(pane);
  return pane;
}

/** Total `frames` drawn and per-frame pull counts after writing chunks. */
async function drawChunks(pane: Pane, chunks: readonly string[]) {
  const pulls: number[] = [];
  for (const chunk of chunks) {
    pane.write(chunk);
    pulls.push((await pane.settle()).frames);
  }
  return pulls;
}

describe("渲染器每帧工作量", () => {
  test("大屏流式输出：每段输出画一帧，只从屏幕 SAB 拉一次", async (context) => {
    if (skip) return context.skip(skip);
    const pane = await mount(LARGE);
    pane.write(HIDE_CURSOR);
    await pane.settle();
    const pulls = await drawChunks(pane, stream);
    expect(pulls).toEqual(pulls.map(() => 1));
  });

  test("80×24 回显：每个字符画一帧，只拉一次", async (context) => {
    if (skip) return context.skip(skip);
    const pane = await mount(SMALL);
    pane.write("\x1b[2J\x1b[H$ ");
    await pane.settle();
    const pulls = await drawChunks(
      pane,
      Array.from({ length: 20 }, () => "a"),
    );
    expect(pulls).toEqual(pulls.map(() => 1));
  });

  test("回看平滑滚动：亚行平移的每一帧都不重新拉屏幕 SAB", async (context) => {
    if (skip) return context.skip(skip);
    const pane = await mount(LARGE);
    pane.write(HIDE_CURSOR);
    await drawChunks(pane, stream);
    const canvas = pane.host.querySelector("canvas");
    if (!canvas) throw new Error("视图里没有画布");
    const step = pane.view.cellSize.height * SCROLL_STEP_ROWS;
    const pulls: number[] = [];
    for (let index = 0; index < SCROLL_FRAMES; index += 1) {
      canvas.dispatchEvent(
        new WheelEvent("wheel", { deltaY: -step, deltaMode: 0, bubbles: true, cancelable: true }),
      );
      await nextFrames(1);
      pulls.push((await pane.settle()).frames);
    }
    // Without enough history to actually scroll, zero pulls below would prove nothing.
    expect(pane.view.getScroll().offset).toBeGreaterThan(SCROLL_FRAMES * SCROLL_STEP_ROWS * 0.5);
    expect(pulls).toEqual(pulls.map(() => 0));
  });

  test("四个窗格同批刷屏：每个窗格每段输出各拉一次", async (context) => {
    if (skip) return context.skip(skip);
    const four = await Promise.all([0, 1, 2, 3].map(() => mount({ cols: 120, rows: 35 })));
    for (const pane of four) pane.write(HIDE_CURSOR);
    await Promise.all(four.map((pane) => pane.settle()));
    for (const chunk of stream.slice(0, 20)) {
      for (const pane of four) pane.write(chunk);
      const events = await Promise.all(four.map((pane) => pane.settle()));
      expect(events.map((event) => event.frames)).toEqual([1, 1, 1, 1]);
    }
  });
});

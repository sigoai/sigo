// Acceptance (SIGO-286): single surface -- multiple panes render onto the same canvas and GPU context, each inside the
// clip rect given by layout; panes omitted from layout are not drawn, and the canvas is transparent outside panes
// (exposing the page); updating layout moves panes immediately. The renderer submits only on the main thread (ADR-0028),
// and WebGPU shares the exact same assertions as the forced WebGL2 fallback. Screens are manually published via
// @sigo/terminal-vt's ScreenWriter public format (as in screen.test); text is read from the renderer, while positions
// and colors are checked from full-page screenshot pixels.
import { ScreenWriter, type PackedFrame } from "@sigo/terminal-vt/screen";
import { afterEach, beforeAll, describe, expect, test } from "vitest";
import { page } from "vitest/browser";

import type {
  ChromeTokens,
  PaneChrome,
  TerminalRendererHost,
  TerminalRendererLook,
} from "./client.ts";
import {
  createTestHost,
  loadProbeFonts,
  PROBE_FONT,
  prerequisites,
  shoot,
} from "./testing/panes.ts";
import type { Pixels } from "./testing/panes.ts";

let skip: string | undefined;
const cleanups: (() => void)[] = [];

beforeAll(async () => {
  await page.viewport(800, 400);
  skip = await prerequisites();
  await loadProbeFonts();
});

afterEach(() => {
  for (const cleanup of cleanups.splice(0).toReversed()) cleanup();
});

const COLS = 8;
const ROWS = 2;
const CELL = { width: 10, height: 20 };

function frame(lines: readonly string[]): PackedFrame {
  const cells = new Uint32Array(COLS * ROWS * 4);
  lines.forEach((line, y) => {
    for (let x = 0; x < line.length && x < COLS; x += 1)
      cells[(y * COLS + x) * 4] = line.codePointAt(x) ?? 0;
  });
  const info = new Uint32Array(32);
  info[0] = COLS;
  info[1] = ROWS;
  return {
    cols: COLS,
    rows: ROWS,
    info,
    cells,
    extras: new Uint32Array(ROWS * 256),
    dirty: new Uint8Array(ROWS).fill(1),
  };
}

function look(background: number): TerminalRendererLook {
  return {
    cols: COLS,
    rows: ROWS,
    cellWidth: CELL.width,
    cellHeight: CELL.height,
    baseline: 15,
    dpr: window.devicePixelRatio || 1,
    fontFamily: PROBE_FONT,
    fontSize: 15,
    foreground: 0xe8e8e8,
    background,
    cursor: 0xffcc00,
    palette: Array.from({ length: 16 }, () => 0),
    cursorStyle: "block",
    focused: false,
    cursorBlink: false,
    selectionBackground: 0x334455,
    selectionForeground: 0xffffff,
  };
}

const RED = 0x802020;
const BLUE = 0x203080;

const rgb = (value: number) => ({
  r: (value >> 16) & 255,
  g: (value >> 8) & 255,
  b: value & 255,
  alpha: 1,
});

/** Distinct token colors so each chrome element is identifiable in screenshots. */
const CHROME_TOKENS: ChromeTokens = {
  fontFamily: "sans-serif",
  fonts: {
    title: { size: 13, lineHeight: 18, weight: 600 },
    subtitle: { size: 13, lineHeight: 18, weight: 400 },
    caption: { size: 11, lineHeight: 16, weight: 400 },
  },
  colors: {
    cardFocused: rgb(0x2a3b4c),
    card: rgb(0x223344),
    rule: rgb(0x102030),
    title: rgb(0xf0f0f0),
    titleMuted: rgb(0x909090),
    subtitle: rgb(0xb0b0b0),
    caption: rgb(0xa0a0a0),
    iconMuted: rgb(0x808080),
    iconStrong: rgb(0xffffff),
    menu: rgb(0xe0e0e0),
    attention: rgb(0xff3030),
    active: rgb(0xffb000),
    done: rgb(0x30d070),
    danger: rgb(0xff3030),
    ground: rgb(0x000000),
    offline: rgb(0x909090),
    divider: rgb(0x00c0ff),
  },
  metrics: {
    headerHeight: 32,
    rule: 1,
    padStart: 14,
    padEnd: 8,
    gap: 8,
    trailingGap: 6,
    icon: 16,
    statusBox: 16,
    dot: 6,
    exitedIcon: 12,
    offlineDot: 8,
    menuBox: 24,
    menuIcon: 14,
    radius: 16,
    dividerLine: 2,
    dragDim: 0.55,
  },
};

const TITLE_BAR: PaneChrome = {
  focused: true,
  title: "Build",
  icon: {
    vector: {
      key: "square",
      viewBox: [0, 0, 16, 16],
      layers: [{ path: "M0 0H16V16H0Z", fill: rgb(0xff0000) }],
    },
    tone: "brand",
  },
  status: "done",
  muted: false,
  menu: true,
};

/** `over` composited onto `base` at opacity `alpha`. */
function mix(base: number, over: number, alpha: number) {
  const channel = (shift: number) =>
    Math.round(((base >> shift) & 255) * (1 - alpha) + ((over >> shift) & 255) * alpha);
  return (channel(16) << 16) | (channel(8) << 8) | channel(0);
}

function host(backend: "auto" | "webgl2"): TerminalRendererHost {
  const created = createTestHost(backend);
  cleanups.push(() => created.dispose());
  return created;
}

function rgbAt(image: Pixels, x: number, y: number, container: Element) {
  const scale = image.width / container.getBoundingClientRect().width;
  const at = (Math.round(y * scale) * image.width + Math.round(x * scale)) * 4;
  return (
    ((image.data[at] ?? 0) << 16) | ((image.data[at + 1] ?? 0) << 8) | (image.data[at + 2] ?? 0)
  );
}

/** Number of pixels in the region differing noticeably from background (ink). */
function ink(
  image: Pixels,
  box: { x: number; y: number; width: number; height: number },
  container: Element,
  background: number,
) {
  let count = 0;
  for (let y = box.y; y < box.y + box.height; y += 1)
    for (let x = box.x; x < box.x + box.width; x += 1)
      if (!near(rgbAt(image, x, y, container), background)) count += 1;
  return count;
}

function near(actual: number, expected: number) {
  const channels = (value: number) => [(value >> 16) & 255, (value >> 8) & 255, value & 255];
  const a = channels(actual);
  return channels(expected).every((value, index) => Math.abs(value - (a[index] ?? 0)) <= 3);
}

async function mountSurface(backend: "auto" | "webgl2") {
  const gpu = host(backend);
  const container = document.createElement("div");
  Object.assign(container.style, {
    position: "fixed",
    left: "0",
    top: "0",
    width: "600px",
    height: "300px",
    background: "#ffffff",
  });
  document.body.append(container);
  cleanups.push(() => container.remove());
  const surface = gpu.createSurface();
  cleanups.push(() => surface.dispose());
  surface.attach(container);
  const panes = [RED, BLUE].map((background, index) => {
    const slot = document.createElement("div");
    container.append(slot);
    const renderer = surface.createRenderer({ report: true });
    cleanups.push(() => renderer.dispose());
    renderer.attach(slot);
    renderer.configure(look(background));
    const writer = new ScreenWriter(COLS, ROWS);
    writer.publish(frame([index ? "pane B" : "pane A", "single"]), "");
    renderer.attachScreen(writer.buffer);
    return { renderer, writer };
  });
  const [a, b] = panes;
  if (!a || !b) throw new Error("缺窗格");
  return { gpu, surface, container, a, b };
}

const CONFIGS = [{ backend: "auto" }, { backend: "webgl2" }] as const;

/** Count canvas submissions: `queue.submit` for WebGPU, draw calls for WebGL2. */
function countDraws() {
  const counter = { count: 0, restore: () => undefined as void };
  const restores: (() => void)[] = [];
  const wrap = (proto: object | undefined, name: string) => {
    if (!proto) return;
    const original = Reflect.get(proto, name) as unknown;
    if (typeof original !== "function") return;
    Reflect.set(proto, name, function (this: unknown, ...args: unknown[]) {
      counter.count += 1;
      return Reflect.apply(original, this, args);
    });
    restores.push(() => Reflect.set(proto, name, original));
  };
  wrap(globalThis.GPUQueue?.prototype, "submit");
  for (const name of ["drawArrays", "drawElements", "drawArraysInstanced", "drawElementsInstanced"])
    wrap(globalThis.WebGL2RenderingContext?.prototype, name);
  counter.restore = () => {
    for (const restore of restores) restore();
  };
  return counter;
}

test("渲染宿主在主线程提交：开单画布、开窗格都不起 Worker（SIGO-282 A8）", async (context) => {
  if (skip) return context.skip(skip);
  const Original = globalThis.Worker;
  let started = 0;
  globalThis.Worker = class extends Original {
    constructor(...args: ConstructorParameters<typeof Worker>) {
      super(...args);
      started += 1;
    }
  };
  try {
    const gpu = createTestHost("auto");
    cleanups.push(() => gpu.dispose());
    const container = document.createElement("div");
    document.body.append(container);
    cleanups.push(() => container.remove());
    const surface = gpu.createSurface();
    cleanups.push(() => surface.dispose());
    surface.attach(container);
    const renderer = surface.createRenderer();
    cleanups.push(() => renderer.dispose());
    renderer.attach(container);
    renderer.configure(look(RED));
    surface.layout({ width: 200, height: 100, panes: [] });
    expect(await renderer.status).toEqual({ kind: "ready" });
  } finally {
    globalThis.Worker = Original;
  }
  expect(started).toBe(0);
});

describe.each(CONFIGS)("ActiveRendererPool ($backend)", ({ backend }) => {
  test("cold and warm slot switches submit the complete target scene in the same call, and slots stay bounded by the stage", async (context) => {
    if (skip) return context.skip(skip);
    const gpu = host(backend);
    const container = document.createElement("div");
    Object.assign(container.style, {
      position: "fixed",
      left: "0",
      top: "0",
      width: "600px",
      height: "300px",
    });
    document.body.append(container);
    cleanups.push(() => container.remove());
    const surface = gpu.createSurface();
    cleanups.push(() => surface.dispose());
    surface.attach(container);
    const presented: string[] = [];
    const panes = Array.from({ length: 16 }, (_, index) => {
      const slot = document.createElement("div");
      container.append(slot);
      const renderer = surface.createRenderer();
      cleanups.push(() => renderer.dispose());
      renderer.attach(slot);
      renderer.configure(look(index % 2 ? BLUE : RED));
      const writer = new ScreenWriter(COLS, ROWS);
      writer.publish(frame([`pane ${index}`, "pooled"]), "");
      renderer.attachScreen(writer.buffer);
      cleanups.push(renderer.observePresented((_frame, read) => presented.push(read())));
      return { renderer, writer };
    });
    const rendererAt = (index: number) => {
      const renderer = panes[index]?.renderer;
      if (!renderer) throw new Error(`No pane ${index}`);
      return renderer;
    };
    const place = (indexes: readonly number[]) => {
      presented.length = 0;
      const seq = surface.layout({
        width: 600,
        height: 300,
        panes: indexes.map((index, at) => ({
          renderer: rendererAt(index),
          clip: { x: (at % 4) * 140, y: Math.floor(at / 4) * 60, width: 130, height: 50 },
          origin: { x: 4, y: 4 },
        })),
      });
      return { seq, presented: [...presented] };
    };
    await surface.whenPresented(place([0, 1]).seq);
    await expect.poll(() => gpu.poolStats()?.slots).toBe(2);
    // Seven two-pane scenes across 14 panes: every switch, including cold slots reused from earlier scenes, submits the
    // target scene's full text inside the layout call (zero intermediate frames).
    for (let scene = 1; scene < 8; scene += 1) {
      const pair = [2 * (scene % 8), 2 * (scene % 8) + 1];
      expect(place(pair).presented).toEqual(pair.map((index) => `pane ${index}\npooled`));
      expect(gpu.poolStats()?.slots).toBeLessThanOrEqual(12);
    }
    expect(place([0, 1]).presented).toEqual(["pane 0\npooled", "pane 1\npooled"]);
    // One scene with 16 panes grows the pool elastically; leaving it frees the slots beyond 12.
    const all = panes.map((_, index) => index);
    expect(place(all).presented).toHaveLength(16);
    expect(gpu.poolStats()?.slots).toBe(16);
    expect(place([2, 3]).presented).toEqual(["pane 2\npooled", "pane 3\npooled"]);
    expect(gpu.poolStats()?.slots).toBe(12);
  });
});

describe.each(CONFIGS)("单画布（$backend）", ({ backend }) => {
  test("两个窗格画在同一块画布的各自裁剪区，窗格之外透明；layout 之外的窗格不画，换 layout 即挪过去", async (context) => {
    if (skip) return context.skip(skip);
    const { gpu, surface, container, a, b } = await mountSurface(backend);
    const clipA = { x: 20, y: 20, width: 200, height: 100 };
    const clipB = { x: 300, y: 20, width: 200, height: 100 };
    const origin = { x: 8, y: 8 };
    let seq = surface.layout({
      width: 600,
      height: 300,
      panes: [
        { renderer: a.renderer, clip: clipA, origin },
        { renderer: b.renderer, clip: clipB, origin },
      ],
    });
    // When this whole file runs alongside other browser tests, WebKit surface creation and presentation can exceed the default 1s timeout.
    await expect.poll(() => a.renderer.readText()).toBe("pane A\nsingle");
    await expect.poll(() => b.renderer.readText()).toBe("pane B\nsingle");
    await surface.whenPresented(seq);
    expect(await gpu.backend).toMatch(backend === "auto" ? /^(webgpu|webgl2)$/ : /^webgl2$/);
    // Single canvas only: the two pane containers hold transparent placeholders.
    expect(container.querySelectorAll("canvas[data-terminal-surface]")).toHaveLength(1);

    // WebKit: timing of when a canvas appears on screen after GPU completion is non-deterministic (first shot of a new canvas is often blank); poll until visible.
    await expect
      .poll(async () => near(rgbAt(await shoot(container), 210, 110, container), RED))
      .toBe(true);
    let shot = await shoot(container);
    // Bottom-right corner of clip (padding outside cells) shows pane background; between panes and outside clips shows page white.
    expect(near(rgbAt(shot, 210, 110, container), RED)).toBe(true);
    expect(near(rgbAt(shot, 490, 110, container), BLUE)).toBe(true);
    expect(near(rgbAt(shot, 260, 60, container), 0xffffff)).toBe(true);
    expect(near(rgbAt(shot, 210, 150, container), 0xffffff)).toBe(true);
    // Glyphs actually rendered: non-background ink appears in row 1's cell region (6 cols x 1 row from origin).
    expect(ink(shot, { x: 28, y: 28, width: 60, height: 20 }, container, RED)).toBeGreaterThan(20);
    expect(ink(shot, { x: 308, y: 28, width: 60, height: 20 }, container, BLUE)).toBeGreaterThan(
      20,
    );

    // Render only B, moved to bottom-left: A's previous position exposes page white.
    seq = surface.layout({
      width: 600,
      height: 300,
      panes: [{ renderer: b.renderer, clip: { x: 20, y: 160, width: 200, height: 100 }, origin }],
    });
    await surface.whenPresented(seq);
    shot = await shoot(container);
    expect(near(rgbAt(shot, 210, 110, container), 0xffffff)).toBe(true);
    expect(near(rgbAt(shot, 490, 110, container), 0xffffff)).toBe(true);
    expect(near(rgbAt(shot, 210, 250, container), BLUE)).toBe(true);

    // Panes outside layout still receive content (read from the screen SAB, ADR-0049): publish a frame and read back the updated text. Since visible panes
    // did not change, the surface neither redraws nor submits (SIGO-296: background streaming panes update every frame
    // without triggering full-surface redraws and presentations).
    const draws = countDraws();
    try {
      a.writer.publish(frame(["pane A2", "hidden"]), "");
      await expect.poll(() => a.renderer.readText()).toBe("pane A2\nhidden");
      await new Promise((resolve) => requestAnimationFrame(() => setTimeout(resolve, 50)));
      expect(draws.count).toBe(0);
      // Visible panes still redraw normally when updated.
      b.writer.publish(frame(["pane B2", "shown"]), "");
      await expect.poll(() => b.renderer.readText()).toBe("pane B2\nshown");
      expect(draws.count).toBeGreaterThan(0);
    } finally {
      draws.restore();
    }
  });

  test("单画布部分脏窗格更新、布局互换与越界裁切无残影错位，且画布按容器步进不按整屏过量分配", async (context) => {
    if (skip) return context.skip(skip);
    const { surface, container, a, b } = await mountSurface(backend);
    const clipA = { x: 20, y: 20, width: 200, height: 100 };
    const clipB = { x: 300, y: 20, width: 200, height: 100 };
    const origin = { x: 8, y: 8 };
    let seq = surface.layout({
      width: 600,
      height: 300,
      panes: [
        { renderer: a.renderer, clip: clipA, origin },
        { renderer: b.renderer, clip: clipB, origin },
      ],
    });
    await surface.whenPresented(seq);
    await expect
      .poll(async () => near(rgbAt(await shoot(container), 210, 110, container), RED))
      .toBe(true);

    // 600x300 container rounds up in 256 CSS px steps to 768x512 instead of over-allocating to window.screen.
    const canvas = container.querySelector<HTMLCanvasElement>("canvas[data-terminal-surface]");
    expect(canvas?.style.width).toBe("768px");
    expect(canvas?.style.height).toBe("512px");

    // Resizing container within the same 256px step reuses the existing canvas.
    seq = surface.layout({
      width: 640,
      height: 320,
      panes: [
        { renderer: a.renderer, clip: clipA, origin },
        { renderer: b.renderer, clip: clipB, origin },
      ],
    });
    await surface.whenPresented(seq);
    expect(container.querySelector("canvas[data-terminal-surface]")).toBe(canvas);

    // Update only A's text while B stays completely clean: A updates, B stays intact with no black artifacts, and gap stays transparent white.
    a.writer.publish(frame(["AAAAAAAA", "BBBBBBBB"]), "");
    await expect.poll(() => a.renderer.readText()).toBe("AAAAAAAA\nBBBBBBBB");
    await a.renderer.whenRendered(AbortSignal.timeout(5000));
    let shot = await shoot(container);
    expect(near(rgbAt(shot, 210, 110, container), RED)).toBe(true);
    expect(near(rgbAt(shot, 490, 110, container), BLUE)).toBe(true);
    expect(near(rgbAt(shot, 260, 60, container), 0xffffff)).toBe(true);
    expect(ink(shot, { x: 28, y: 28, width: 80, height: 40 }, container, RED)).toBeGreaterThan(40);
    expect(ink(shot, { x: 308, y: 28, width: 60, height: 20 }, container, BLUE)).toBeGreaterThan(
      20,
    );

    // Swap A and B positions and clip A slightly out of bounds; verify no stale pixels remain and new positions align cleanly.
    seq = surface.layout({
      width: 600,
      height: 300,
      panes: [
        { renderer: b.renderer, clip: { x: 20, y: 150, width: 200, height: 100 }, origin },
        { renderer: a.renderer, clip: { x: -10, y: 20, width: 120, height: 100 }, origin },
      ],
    });
    await surface.whenPresented(seq);
    shot = await shoot(container);
    // Previous right-side B region should restore full page white with no ghosting.
    expect(near(rgbAt(shot, 400, 70, container), 0xffffff)).toBe(true);
    // New bottom-left B region shows blue background with ink.
    expect(near(rgbAt(shot, 210, 240, container), BLUE)).toBe(true);
    expect(ink(shot, { x: 28, y: 158, width: 60, height: 20 }, container, BLUE)).toBeGreaterThan(
      20,
    );
    // Out-of-bounds clipped A is red within x=0..110 and restores white beyond x=130.
    expect(near(rgbAt(shot, 100, 110, container), RED)).toBe(true);
    expect(near(rgbAt(shot, 130, 110, container), 0xffffff)).toBe(true);
  });

  test("draws title bars, divider accent lines, and drag dims natively in the pane pass from tokens and structured metadata (SIGO-529)", async (context) => {
    if (skip) return context.skip(skip);
    const { surface, container, a } = await mountSurface(backend);
    surface.setChromeTokens(CHROME_TOKENS);
    const card = { x: 20, y: 20, width: 360, height: 140 };
    const clip = { x: 20, y: 52, width: 360, height: 108 };
    const origin = { x: 8, y: 8 };
    let seq = surface.layout({
      width: 600,
      height: 300,
      panes: [{ renderer: a.renderer, clip, origin }],
      titleBars: [{ rect: card, chrome: TITLE_BAR }],
      dividers: [{ rect: { x: 380, y: 20, width: 6, height: 140 }, axis: "row", alpha: 1 }],
    });
    await surface.whenPresented(seq);
    await expect
      .poll(async () => near(rgbAt(await shoot(container), 300, 26, container), 0x2a3b4c))
      .toBe(true);
    let shot = await shoot(container);
    // Rounded top-left corner stays transparent (page white); the bottom rule is the rule token.
    expect(near(rgbAt(shot, 20, 20, container), 0xffffff)).toBe(true);
    expect(near(rgbAt(shot, 300, 51, container), 0x102030)).toBe(true);
    // Brand mark (solid red square) at the leading pad, centred on the 31px row.
    expect(near(rgbAt(shot, 42, 35, container), 0xff0000)).toBe(true);
    // Title text ink after the mark; status dot (done color) after the title button; menu glyph ink at the trailing edge.
    expect(ink(shot, { x: 58, y: 26, width: 30, height: 14 }, container, 0x2a3b4c)).toBeGreaterThan(
      20,
    );
    expect(
      ink(shot, { x: 345, y: 30, width: 20, height: 12 }, container, 0x2a3b4c),
    ).toBeGreaterThan(3);
    // Divider accent line: 2px centred in the 6px gap.
    expect(near(rgbAt(shot, 383, 90, container), 0x00c0ff)).toBe(true);
    expect(near(rgbAt(shot, 381, 90, container), 0xffffff)).toBe(true);
    // The pane under the title bar is untouched.
    expect(near(rgbAt(shot, 300, 150, container), RED)).toBe(true);

    // A theme switch is a token change: the next frame redraws the title bar with the new backdrop without a new layout from the caller.
    surface.setChromeTokens({
      ...CHROME_TOKENS,
      colors: { ...CHROME_TOKENS.colors, cardFocused: { r: 0xd0, g: 0xe0, b: 0xf0, alpha: 1 } },
    });
    await expect
      .poll(async () => near(rgbAt(await shoot(container), 300, 26, container), 0xd0e0f0))
      .toBe(true);

    // Moving the card moves its title bar in the same frame as the pane; a drag dim washes the card; leaving title bars out stops drawing them.
    seq = surface.layout({
      width: 600,
      height: 300,
      panes: [{ renderer: a.renderer, clip: { ...clip, y: 152 }, origin }],
      titleBars: [{ rect: { ...card, y: 120 }, chrome: TITLE_BAR }],
      dims: [{ ...card, y: 120 }],
    });
    await surface.whenPresented(seq);
    shot = await shoot(container);
    expect(near(rgbAt(shot, 300, 26, container), 0xffffff)).toBe(true);
    // 55% black ground over the backdrop d0e0f0.
    expect(near(rgbAt(shot, 300, 126, container), mix(0xd0e0f0, 0x000000, 0.55))).toBe(true);
    seq = surface.layout({
      width: 600,
      height: 300,
      panes: [{ renderer: a.renderer, clip: { ...clip, y: 152 }, origin }],
    });
    await surface.whenPresented(seq);
    shot = await shoot(container);
    expect(near(rgbAt(shot, 300, 126, container), 0xffffff)).toBe(true);
  });

  test("draws title text in bundled Inter through the glyph atlas, with CJK from the platform fallback (SIGO-529)", async (context) => {
    if (skip) return context.skip(skip);
    const { surface, container, a } = await mountSurface(backend);
    surface.setChromeTokens(CHROME_TOKENS);
    const card = { x: 20, y: 20, width: 360, height: 140 };
    const seq = surface.layout({
      width: 600,
      height: 300,
      panes: [
        {
          renderer: a.renderer,
          clip: { x: 20, y: 52, width: 360, height: 108 },
          origin: { x: 8, y: 8 },
        },
      ],
      titleBars: [{ rect: card, chrome: { ...TITLE_BAR, title: "构建中 Build" } }],
    });
    await surface.whenPresented(seq);
    await expect
      .poll(async () => near(rgbAt(await shoot(container), 300, 26, container), 0x2a3b4c))
      .toBe(true);
    const shot = await shoot(container);
    // Three CJK clusters (platform fallback) right after the mark, then the Latin word in Inter.
    expect(ink(shot, { x: 58, y: 26, width: 36, height: 14 }, container, 0x2a3b4c)).toBeGreaterThan(
      30,
    );
    expect(
      ink(shot, { x: 100, y: 26, width: 40, height: 14 }, container, 0x2a3b4c),
    ).toBeGreaterThan(20);
  });

  test("masks rounded pane corners to transparent with smooth anti-aliasing and restores square corners when cleared", async (context) => {
    if (skip) return context.skip(skip);
    const { surface, container, a } = await mountSurface(backend);
    const clip = { x: 20, y: 20, width: 200, height: 100 };
    const origin = { x: 8, y: 8 };
    let seq = surface.layout({
      width: 600,
      height: 300,
      panes: [{ renderer: a.renderer, clip, origin, radius: { tl: 0, tr: 0, br: 16, bl: 16 } }],
    });
    await surface.whenPresented(seq);
    await expect
      .poll(async () => near(rgbAt(await shoot(container), 120, 70, container), RED))
      .toBe(true);

    let shot = await shoot(container);
    // Square top corners stay filled with pane background.
    expect(near(rgbAt(shot, 22, 22, container), RED)).toBe(true);
    expect(near(rgbAt(shot, 218, 22, container), RED)).toBe(true);
    // Outer regions of the 16px bottom corners are masked transparent, exposing the white container.
    expect(near(rgbAt(shot, 22, 118, container), 0xffffff)).toBe(true);
    expect(near(rgbAt(shot, 218, 118, container), 0xffffff)).toBe(true);
    // Pixels just inside the 16px arcs keep the pane background.
    expect(near(rgbAt(shot, 36, 114, container), RED)).toBe(true);
    expect(near(rgbAt(shot, 204, 114, container), RED)).toBe(true);
    // Diagonal across the bottom-left arc includes an anti-aliased blended pixel between white and RED.
    const scale = shot.width / container.getBoundingClientRect().width;
    let blended = 0;
    for (let step = 0; step <= Math.round(16 * scale); step += 1) {
      const px = Math.round(20 * scale) + step;
      const py = Math.round(120 * scale) - 1 - step;
      const at = (py * shot.width + px) * 4;
      const rgb =
        ((shot.data[at] ?? 0) << 16) | ((shot.data[at + 1] ?? 0) << 8) | (shot.data[at + 2] ?? 0);
      if (!near(rgb, RED) && !near(rgb, 0xffffff)) blended += 1;
    }
    expect(blended).toBeGreaterThan(0);

    // Dropping radius immediately restores square bottom corners.
    seq = surface.layout({
      width: 600,
      height: 300,
      panes: [{ renderer: a.renderer, clip, origin }],
    });
    await surface.whenPresented(seq);
    shot = await shoot(container);
    expect(near(rgbAt(shot, 22, 118, container), RED)).toBe(true);
    expect(near(rgbAt(shot, 218, 118, container), RED)).toBe(true);

    // Clipped offscreen edge does not draw a phantom rounded corner, while the unclipped corner still rounds.
    seq = surface.layout({
      width: 600,
      height: 300,
      panes: [
        {
          renderer: a.renderer,
          clip: { x: -10, y: 20, width: 120, height: 100 },
          origin,
          radius: { tl: 0, tr: 0, br: 16, bl: 16 },
        },
      ],
    });
    await surface.whenPresented(seq);
    shot = await shoot(container);
    expect(near(rgbAt(shot, 2, 118, container), RED)).toBe(true);
    expect(near(rgbAt(shot, 108, 118, container), 0xffffff)).toBe(true);
  });

  test("scales pane cells and glyphs visually without reflowing the grid and restores 1:1 scale when cleared", async (context) => {
    if (skip) return context.skip(skip);
    const { surface, container, a } = await mountSurface(backend);
    const origin = { x: 8, y: 8 };
    // Unscaled: 6 chars ("pane A", 60px wide) start at x = 20 + 8 = 28..88, so x = 100..150 is pure RED background.
    let seq = surface.layout({
      width: 600,
      height: 300,
      panes: [{ renderer: a.renderer, clip: { x: 20, y: 20, width: 200, height: 100 }, origin }],
    });
    await surface.whenPresented(seq);
    await expect
      .poll(async () => near(rgbAt(await shoot(container), 190, 90, container), RED))
      .toBe(true);
    let shot = await shoot(container);
    expect(ink(shot, { x: 100, y: 28, width: 50, height: 20 }, container, RED)).toBe(0);

    // At 2x scale inside a doubled clip (400x200), "pane A" stretches to x = 20 + 16..136, y = 20 + 16..56,
    // while the backdrop still covers the full 400x200 clip rect.
    seq = surface.layout({
      width: 600,
      height: 300,
      panes: [
        {
          renderer: a.renderer,
          clip: { x: 20, y: 20, width: 400, height: 200 },
          origin,
          scale: { x: 2, y: 2 },
        },
      ],
    });
    await surface.whenPresented(seq);
    shot = await shoot(container);
    expect(ink(shot, { x: 100, y: 36, width: 50, height: 40 }, container, RED)).toBeGreaterThan(20);
    expect(near(rgbAt(shot, 410, 210, container), RED)).toBe(true);
    expect(near(rgbAt(shot, 430, 210, container), 0xffffff)).toBe(true);

    // Clearing scale immediately restores 1:1 glyph placement.
    seq = surface.layout({
      width: 600,
      height: 300,
      panes: [{ renderer: a.renderer, clip: { x: 20, y: 20, width: 200, height: 100 }, origin }],
    });
    await surface.whenPresented(seq);
    shot = await shoot(container);
    expect(ink(shot, { x: 100, y: 28, width: 50, height: 20 }, container, RED)).toBe(0);
  });

  test("shares the WebGPU glyph atlas across surfaces, renders matching glyph pixels, and redraws all surfaces when local fonts arrive without resetting on new panes", async (context) => {
    if (skip) return context.skip(skip);

    let atlasTextureCreates = 0;
    const origCreateTexture = globalThis.GPUDevice?.prototype.createTexture;
    if (globalThis.GPUDevice?.prototype && typeof origCreateTexture === "function") {
      globalThis.GPUDevice.prototype.createTexture = function (
        this: GPUDevice,
        descriptor: GPUTextureDescriptor,
      ) {
        if (descriptor?.label === "glyph atlas") atlasTextureCreates += 1;
        return origCreateTexture.call(this, descriptor);
      };
      cleanups.push(() => {
        globalThis.GPUDevice.prototype.createTexture = origCreateTexture;
      });
    }

    const customFamily = `"SharedAtlasMono-${backend}", monospace`;
    let resolveFonts: ((fonts: unknown[]) => void) | undefined;
    let queryCount = 0;
    const win = window as unknown as { queryLocalFonts?: () => Promise<unknown[]> };
    const origQueryLocalFonts = win.queryLocalFonts;
    win.queryLocalFonts = () => {
      queryCount += 1;
      return new Promise<unknown[]>((resolve) => {
        resolveFonts = resolve;
      });
    };
    cleanups.push(() => {
      if (origQueryLocalFonts) win.queryLocalFonts = origQueryLocalFonts;
      else delete win.queryLocalFonts;
    });
    if (navigator.permissions) {
      const origPermQuery = navigator.permissions.query.bind(navigator.permissions);
      navigator.permissions.query = (desc: PermissionDescriptor) => {
        if ((desc as { name?: string })?.name === "local-fonts") {
          return Promise.resolve({ state: "granted" } as PermissionStatus);
        }
        return origPermQuery(desc);
      };
      cleanups.push(() => {
        navigator.permissions.query = origPermQuery;
      });
    }

    const customLook: TerminalRendererLook = {
      ...look(RED),
      fontFamily: customFamily,
    };
    const sampleLines = ["Atlas 42", "┌──────┐"] as const;
    const clip = { x: 12, y: 12, width: 160, height: 80 };
    const origin = { x: 8, y: 8 };
    const inkBox = { x: 20, y: 20, width: 80, height: 40 };

    const mountLayer = (left: number) => {
      const layerHost = host(backend);
      const container = document.createElement("div");
      Object.assign(container.style, {
        position: "fixed",
        left: `${left}px`,
        top: "0",
        width: "240px",
        height: "140px",
        background: "#ffffff",
      });
      document.body.append(container);
      cleanups.push(() => container.remove());
      const surface = layerHost.createSurface();
      cleanups.push(() => surface.dispose());
      surface.attach(container);
      const openLayerPane = () => {
        const slot = document.createElement("div");
        container.append(slot);
        const pane = surface.createRenderer({ report: true });
        cleanups.push(() => pane.dispose());
        pane.attach(slot);
        pane.configure(customLook);
        const writer = new ScreenWriter(COLS, ROWS);
        writer.publish(frame(sampleLines), "");
        pane.attachScreen(writer.buffer);
        return { pane, writer };
      };
      return { layerHost, container, surface, openLayerPane };
    };

    const layerA = mountLayer(0);
    const paneA1 = layerA.openLayerPane();
    const seqA1 = layerA.surface.layout({
      width: 240,
      height: 140,
      panes: [{ renderer: paneA1.pane, clip, origin }],
    });
    await expect.poll(() => paneA1.pane.readText()).toBe("Atlas 42\n┌──────┐");
    await layerA.surface.whenPresented(seqA1);
    await expect
      .poll(async () => ink(await shoot(layerA.container), inkBox, layerA.container, RED))
      .toBeGreaterThan(30);
    const chosenBackend = await layerA.layerHost.backend;
    const atlasAfterLayerA = atlasTextureCreates;

    // Opening a second surface + pane on the same page with identical glyph metrics must reuse the WebDevice glyph atlas on WebGPU.
    const layerB = mountLayer(260);
    const paneB1 = layerB.openLayerPane();
    const seqB1 = layerB.surface.layout({
      width: 240,
      height: 140,
      panes: [{ renderer: paneB1.pane, clip, origin }],
    });
    await expect.poll(() => paneB1.pane.readText()).toBe("Atlas 42\n┌──────┐");
    await layerB.surface.whenPresented(seqB1);
    await expect
      .poll(async () => ink(await shoot(layerB.container), inkBox, layerB.container, RED))
      .toBeGreaterThan(30);

    expect(chosenBackend === "webgpu" ? atlasTextureCreates : atlasAfterLayerA).toBe(
      atlasAfterLayerA,
    );
    expect(queryCount).toBe(1);

    const shotABefore = await shoot(layerA.container);
    const shotBBefore = await shoot(layerB.container);
    const inkABefore = ink(shotABefore, inkBox, layerA.container, RED);
    const inkBBefore = ink(shotBBefore, inkBox, layerB.container, RED);
    expect(Math.abs(inkABefore - inkBBefore)).toBeLessThanOrEqual(4);

    // Deliver newly discovered local font bytes (bold face registered as Regular so glyph stroke coverage increases deterministically).
    const boldFontResponse = await fetch(
      new URL("../crates/renderer/fonts/JetBrainsMono-Bold.ttf", import.meta.url).href,
    );
    const boldBlob = await boldFontResponse.blob();
    const renderedA = paneA1.pane.whenRendered(AbortSignal.timeout(5000));
    const renderedB = paneB1.pane.whenRendered(AbortSignal.timeout(5000));
    resolveFonts?.([
      {
        family: `SharedAtlasMono-${backend}`,
        style: "Regular",
        postscriptName: "SharedAtlasMono-Regular",
        blob: () => Promise.resolve(boldBlob),
      },
    ]);
    await Promise.all([renderedA, renderedB]);

    // Both surfaces must transition away from the pre-arrival platform fallback font and match each other on the newly registered face.
    await expect
      .poll(async () =>
        Math.abs(ink(await shoot(layerA.container), inkBox, layerA.container, RED) - inkABefore),
      )
      .toBeGreaterThanOrEqual(15);
    await expect
      .poll(async () =>
        Math.abs(ink(await shoot(layerB.container), inkBox, layerB.container, RED) - inkBBefore),
      )
      .toBeGreaterThanOrEqual(15);
    const shotAAfterFont = await shoot(layerA.container);
    const shotBAfterFont = await shoot(layerB.container);
    const inkAAfterFont = ink(shotAAfterFont, inkBox, layerA.container, RED);
    const inkBAfterFont = ink(shotBAfterFont, inkBox, layerB.container, RED);
    expect(inkAAfterFont).toBeGreaterThan(30);
    expect(Math.abs(inkAAfterFont - inkBAfterFont)).toBeLessThanOrEqual(4);

    // Opening another pane joining the already-populated shared atlas must NOT allocate new atlas textures or reset/redraw layer A.
    const atlasBeforePaneB2 = atlasTextureCreates;
    let layerAPresented = 0;
    const stopObservingA = paneA1.pane.observePresented(() => {
      layerAPresented += 1;
    });
    cleanups.push(stopObservingA);

    const paneB2 = layerB.openLayerPane();
    const clipB2 = { x: 12, y: 80, width: 160, height: 52 };
    const seqB2 = layerB.surface.layout({
      width: 240,
      height: 140,
      panes: [
        { renderer: paneB1.pane, clip: { ...clip, height: 60 }, origin },
        { renderer: paneB2.pane, clip: clipB2, origin },
      ],
    });
    await expect.poll(() => paneB2.pane.readText()).toBe("Atlas 42\n┌──────┐");
    await layerB.surface.whenPresented(seqB2);
    expect(chosenBackend === "webgpu" ? atlasTextureCreates : atlasBeforePaneB2).toBe(
      atlasBeforePaneB2,
    );
    expect(layerAPresented).toBe(0);
    expect(queryCount).toBe(1);
    const shotBWithB2 = await shoot(layerB.container);
    expect(ink(shotBWithB2, { x: 20, y: 88, width: 80, height: 40 }, layerB.container, RED)).toBe(
      inkBAfterFont,
    );
  });

  test("parks a hidden surface on a 1x1 canvas while preserving pane SABs and Kitty textures, ignores layout growth while parked, and restores full pixels and chrome in one synchronous submission", async (context) => {
    if (skip) return context.skip(skip);
    const { gpu, surface, container, a } = await mountSurface(backend);
    const chosenBackend = await gpu.backend;
    const dpr = window.devicePixelRatio || 1;
    const clip = { x: 20, y: 60, width: 200, height: 100 };
    const origin = { x: 8, y: 8 };

    // Pack a 4-cell x 1-row magenta Kitty placement at (col=4, row=1).
    const kittyPlacement = Uint32Array.of(
      7, // image id
      1, // generation
      4, // col
      1, // row
      0, // x_offset
      0, // y_offset
      Math.round(4 * CELL.width * dpr), // width (device px)
      Math.round(CELL.height * dpr), // height (device px)
      0, // source_x
      0, // source_y
      1, // source_width
      1, // source_height
      1, // z >= 0 (above cells)
      0, // unused slot
      1, // image_width
      1, // image_height
    );
    const initialFrame = a.writer.publish(
      { ...frame(["parked 1", "kitty   "]), placements: kittyPlacement },
      "",
    );
    a.renderer.putKittyImage({
      image: 7,
      generation: 1,
      frame: initialFrame,
      width: 1,
      height: 1,
      imageWidth: 1,
      imageHeight: 1,
      rgba: Uint8Array.of(255, 0, 255, 255),
    });

    surface.setChromeTokens(CHROME_TOKENS);
    const titleBars = [{ rect: { x: 20, y: 20, width: 200, height: 40 }, chrome: TITLE_BAR }];

    let seq = surface.layout({
      width: 600,
      height: 300,
      panes: [{ renderer: a.renderer, clip, origin }],
      titleBars,
    });
    await expect.poll(() => a.renderer.readText()).toBe("parked 1\nkitty");
    await surface.whenPresented(seq);
    await expect
      .poll(async () => {
        const shot = await shoot(container);
        return (
          near(rgbAt(shot, 150, 26, container), 0x2a3b4c) &&
          near(rgbAt(shot, 88, 98, container), 0xff00ff)
        );
      })
      .toBe(true);

    const oldCanvas = container.querySelector<HTMLCanvasElement>("canvas[data-terminal-surface]");
    expect(oldCanvas).not.toBeNull();

    // Park the surface (simulating a workspace layer moving to `hidden`).
    surface.setParked(true);
    const expectedParkedCanvasSize = chosenBackend === "webgpu" ? 0 : 1;
    expect(container.querySelectorAll("canvas[data-terminal-surface]")).toHaveLength(0);
    expect(oldCanvas?.width).toBe(expectedParkedCanvasSize);
    expect(oldCanvas?.height).toBe(expectedParkedCanvasSize);

    // While parked, window expansion / layout calls and SAB updates must NOT allocate a full-size canvas or submit frames.
    const parkedDraws = countDraws();
    try {
      surface.layout({
        width: 1100,
        height: 700,
        panes: [{ renderer: a.renderer, clip, origin }],
      });
      a.writer.publish({ ...frame(["resumed!", "kitty   "]), placements: kittyPlacement }, "");
      await expect.poll(() => a.renderer.readText()).toBe("resumed!\nkitty");
      await new Promise((resolve) => requestAnimationFrame(() => setTimeout(resolve, 40)));
      expect(parkedDraws.count).toBe(0);
      expect(container.querySelectorAll("canvas[data-terminal-surface]")).toHaveLength(0);
      expect(oldCanvas?.width).toBe(expectedParkedCanvasSize);
      expect(oldCanvas?.height).toBe(expectedParkedCanvasSize);
    } finally {
      parkedDraws.restore();
    }

    // Synchronous unpark + native chrome + layout must submit in the exact same call stack (1 submit on WebGPU) with preserved Kitty pixels.
    const resumeDraws = countDraws();
    try {
      surface.setParked(false);
      seq = surface.layout({
        width: 600,
        height: 300,
        panes: [{ renderer: a.renderer, clip, origin }],
        titleBars,
      });
      expect(resumeDraws.count).toBeGreaterThan(0);
      expect(chosenBackend === "webgpu" ? resumeDraws.count : 1).toBe(1);
    } finally {
      resumeDraws.restore();
    }

    const resumedCanvas = container.querySelector<HTMLCanvasElement>(
      "canvas[data-terminal-surface]",
    );
    expect(resumedCanvas?.style.width).toBe("768px");
    expect(resumedCanvas?.style.height).toBe("512px");
    expect(resumedCanvas?.width).toBe(Math.round(768 * dpr));
    expect(resumedCanvas?.height).toBe(Math.round(512 * dpr));

    await surface.whenPresented(seq);
    await expect
      .poll(async () => {
        const shot = await shoot(container);
        return (
          near(rgbAt(shot, 150, 26, container), 0x2a3b4c) &&
          near(rgbAt(shot, 88, 98, container), 0xff00ff) &&
          ink(shot, { x: 28, y: 68, width: 70, height: 20 }, container, RED) > 25
        );
      })
      .toBe(true);

    // Also verify cold-parked initialization: a surface parked on mount before any layout still opens its panes + Kitty textures on 1x1 and presents on first unpark.
    const coldContainer = document.createElement("div");
    Object.assign(coldContainer.style, {
      position: "fixed",
      left: "0",
      top: "180px",
      width: "300px",
      height: "160px",
      background: "#ffffff",
    });
    document.body.append(coldContainer);
    cleanups.push(() => coldContainer.remove());
    const coldSurface = gpu.createSurface();
    cleanups.push(() => coldSurface.dispose());
    coldSurface.attach(coldContainer);
    coldSurface.setParked(true);

    const coldSlot = document.createElement("div");
    coldContainer.append(coldSlot);
    const coldPane = coldSurface.createRenderer({ report: true });
    cleanups.push(() => coldPane.dispose());
    coldPane.attach(coldSlot);
    coldPane.configure(look(BLUE));
    const coldWriter = new ScreenWriter(COLS, ROWS);
    const coldFrame = coldWriter.publish(
      { ...frame(["cold ok ", "kitty 2 "]), placements: kittyPlacement },
      "",
    );
    coldPane.attachScreen(coldWriter.buffer);
    coldPane.putKittyImage({
      image: 7,
      generation: 1,
      frame: coldFrame,
      width: 1,
      height: 1,
      imageWidth: 1,
      imageHeight: 1,
      rgba: Uint8Array.of(255, 0, 255, 255),
    });

    expect(await coldPane.status).toEqual({ kind: "ready" });
    await expect.poll(() => coldPane.readText()).toBe("cold ok\nkitty 2");
    expect(coldContainer.querySelectorAll("canvas[data-terminal-surface]")).toHaveLength(0);

    coldSurface.setParked(false);
    const coldSeq = coldSurface.layout({
      width: 300,
      height: 160,
      panes: [{ renderer: coldPane, clip: { x: 12, y: 12, width: 200, height: 100 }, origin }],
    });
    await coldSurface.whenPresented(coldSeq);
    await expect
      .poll(async () => {
        const shot = await shoot(coldContainer);
        return (
          near(rgbAt(shot, 80, 50, coldContainer), 0xff00ff) &&
          ink(shot, { x: 20, y: 20, width: 65, height: 20 }, coldContainer, BLUE) > 20
        );
      })
      .toBe(true);
  });
});

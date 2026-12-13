// Acceptance (SIGO-286): single surface -- multiple panes render onto the same canvas and GPU context, each inside the
// clip rect given by layout; panes omitted from layout are not drawn, and the canvas is transparent outside panes
// (exposing the page); updating layout moves panes immediately. The renderer submits only on the main thread (ADR-0028),
// and WebGPU shares the exact same assertions as the forced WebGL2 fallback. Screens are manually published via
// @sigo/terminal-vt's ScreenWriter public format (as in screen.test); text is read from the renderer, while positions
// and colors are checked from full-page screenshot pixels.
import { afterEach, beforeAll, describe, expect, test } from "vitest";

import { createTestHost } from "./testing/panes.ts";
import {
  BLUE,
  CHROME_TOKENS,
  CONFIGS,
  RED,
  countDraws,
  TITLE_BAR,
  disposeSurfaceSuite,
  frame,
  ink,
  look,
  mix,
  mountSurface,
  near,
  prepareSurfaceSuite,
  registerCleanup,
  rgbAt,
  shoot,
} from "./testing/surface-fixtures.ts";

let skip: string | undefined;

beforeAll(async () => {
  skip = await prepareSurfaceSuite();
});

afterEach(() => {
  disposeSurfaceSuite();
});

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
    registerCleanup(() => gpu.dispose());
    const container = document.createElement("div");
    document.body.append(container);
    registerCleanup(() => container.remove());
    const surface = gpu.createSurface();
    registerCleanup(() => surface.dispose());
    surface.attach(container);
    const renderer = surface.createRenderer();
    registerCleanup(() => renderer.dispose());
    renderer.attach(container);
    renderer.configure(look(RED));
    surface.layout({ width: 200, height: 100, panes: [] });
    expect(await renderer.status).toEqual({ kind: "ready" });
  } finally {
    globalThis.Worker = Original;
  }
  expect(started).toBe(0);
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
});

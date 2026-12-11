// Acceptance (SIGO-185): renderer draws all terminal view interaction effects -- selection highlight, link underline,
// draggable scrollbar, scrollback view, cursor blink, and IME preedit; CJK IME candidate anchor and commit Enter
// behave as before. After SIGO-187 removed the legacy renderer, expectations are fixed values: colors come from the
// test theme and default selection color, and ink positions come from screen content (which cells have glyphs),
// instead of side-by-side comparison with the legacy renderer.
import { afterEach, beforeAll, describe, expect, test } from "vitest";
import { cdp, page, userEvent } from "vitest/browser";

import { setBlinkTimers } from "./core.ts";
import {
  cellPixels,
  cellPoint,
  columnBrighter,
  commit,
  compose,
  distance,
  drag,
  ground,
  groundOffenders,
  hexToRgb,
  isChromium,
  mouseAt,
  resetIme,
  rootOf,
  screenOf,
  settle,
} from "./testing/interaction.ts";
import type { Rgb } from "./testing/interaction.ts";
import {
  PROBE_APPEARANCE,
  PROBE_THEME,
  mountPane,
  nextFrames,
  prerequisites,
  shoot,
} from "./testing/panes.ts";
import type { Pane } from "./testing/panes.ts";

const GRID = { cols: 40, rows: 6 } as const;
const HISTORY_LINES = 30;
/** Scrollback line count: 34 lines output, 6 screen rows. */
const SCROLLBACK = HISTORY_LINES + 4 - 6;
/**
 * 30 history lines (L0-L29) followed by 4 content lines and a prompt. The 6 screen rows are: L28, L29,
 * "hello world", "second line", link line, "$ " (cursor at row 5, col 2).
 */
const SCREEN = [
  ...Array.from({ length: HISTORY_LINES }, (_, index) => `L${index}`),
  "hello world",
  "second line",
  "see https://example.com/a ok",
  "$ ",
].join("\r\n");
const CURSOR = { col: 2, row: 5 } as const;
/** Default selection background (omitted by PROBE_THEME). */
const SELECTION = hexToRgb("#d4d4d4");
const BACKGROUND = hexToRgb(PROBE_THEME.background);
const FOREGROUND = hexToRgb(PROBE_THEME.foreground);
const CURSOR_COLOR = hexToRgb(PROBE_THEME.cursor);
/** Exact background match, allowing 2 for compositing rounding (same as render.test). */
const GROUND_LIMIT = 2;

let skip: string | undefined;
const panes: Pane[] = [];

beforeAll(async () => {
  await page.viewport(1200, 800);
  skip = await prerequisites();
});

afterEach(() => {
  for (const pane of panes.splice(0)) pane.cleanup();
  resetIme();
});

async function mount(cursorBlink = false): Promise<Pane> {
  const pane = await mountPane({
    ...GRID,
    appearance: { ...PROBE_APPEARANCE, cursorBlink },
  });
  panes.push(pane);
  pane.write(SCREEN);
  await settle(pane);
  // Playwright WebKit: the first screenshot of a newly created WebGPU canvas on the page is always white
  // (subsequent shots work), so discard one shot first.
  await shoot(canvasOf(pane));
  return pane;
}

function canvasOf(pane: Pane): HTMLCanvasElement {
  const element = pane.host.querySelector("canvas");
  if (!element) throw new Error("视图里没有画布");
  return element;
}

const snap = (pane: Pane) => shoot(canvasOf(pane));

type Shot = Awaited<ReturnType<typeof snap>>;

/** Max rounds to wait for screen to match expectation (each round waits 2 display frames before snapping).
 * Counted in frames rather than wall clock so slower frames under load do not cut off the wait. */
const PAINT_ATTEMPTS = 30;

/**
 * Repeatedly take screenshots until `ready` returns true or attempts are exhausted, returning the last shot so
 * assertions stay at the call site. On WebKit, when a Worker's WebGPU canvas presents after GPU completion is
 * non-deterministic, so the first screenshot after settle occasionally catches the previous frame (SIGO-192 delta 8);
 * waiting a fixed number of frames is unreliable, whereas polling until ready is stable. Does not throw on exhaustion
 * so the caller's assertion reports the exact diff.
 */
async function snapUntil(pane: Pane, ready: (shot: Shot) => boolean): Promise<Shot> {
  let shot = await snap(pane);
  for (let attempt = 0; attempt < PAINT_ATTEMPTS && !ready(shot); attempt += 1) {
    await nextFrames(2);
    shot = await snap(pane);
  }
  return shot;
}

/** Bluish pixels can only come from link underlines (test theme foreground and background are grayscale, so text has no blue). */
function hasUnderline(pixels: readonly Rgb[]) {
  return pixels.some(([r, , b]) => b - r > 40);
}

function hasColor(pixels: readonly Rgb[], color: Rgb) {
  return pixels.some((pixel) => distance(pixel, color) <= 40);
}

/** Maximum color distance from background within the cell (whether ink is present). */
function ink(pixels: readonly Rgb[]) {
  const base = ground(pixels);
  return Math.max(...pixels.map((pixel) => distance(pixel, base)));
}

/** Ink threshold (same as INK_PRESENT in render.test). */
const INK_PRESENT = 48;

describe("选区", () => {
  test("跨行拖选：选区文本正确，选中的格子铺选区底色", async (context) => {
    if (skip) return context.skip(skip);
    const gpu = await mount();
    drag(gpu, [6, 2], [5, 3]);
    expect(gpu.view.getSelection()).toBe("world\nsecond");
    gpu.view.blur();
    await settle(gpu);
    const right = await snapUntil(
      gpu,
      (shot) => distance(ground(cellPixels(shot, GRID, 8, 2)), SELECTION) <= 2,
    );
    expect(distance(ground(cellPixels(right, GRID, 8, 2)), SELECTION)).toBeLessThanOrEqual(2);
    expect(distance(ground(cellPixels(right, GRID, 2, 2)), SELECTION)).toBeGreaterThan(40);
    expect(distance(ground(cellPixels(right, GRID, 6, 3)), SELECTION)).toBeGreaterThan(40);
  });

  test("单击清除选区后高亮消失", async (context) => {
    if (skip) return context.skip(skip);
    const gpu = await mount();
    drag(gpu, [6, 2], [5, 3]);
    await settle(gpu);
    mouseAt(screenOf(gpu), "mousedown", cellPoint(gpu, 0, 0));
    mouseAt(document, "mouseup", cellPoint(gpu, 0, 0));
    await settle(gpu);
    expect(gpu.view.getSelection()).toBe("");
    const shot = await snapUntil(
      gpu,
      (image) => distance(ground(cellPixels(image, GRID, 8, 2)), BACKGROUND) <= 2,
    );
    expect(distance(ground(cellPixels(shot, GRID, 8, 2)), BACKGROUND)).toBeLessThanOrEqual(2);
  });
});

describe("链接", () => {
  test("悬停时整段 URL 画下划线、指针变手形；移开后消失", async (context) => {
    if (skip) return context.skip(skip);
    const gpu = await mount();
    mouseAt(screenOf(gpu), "mousemove", cellPoint(gpu, 8, 4));
    await settle(gpu);
    const underlined = (shot: Shot) =>
      Array.from({ length: GRID.cols }, (_, col) => hasUnderline(cellPixels(shot, GRID, col, 4)));
    // "https://example.com/a" spans cols 4 through 24.
    const expected = Array.from({ length: GRID.cols }, (_, col) => col >= 4 && col <= 24);
    const right = await snapUntil(gpu, (shot) =>
      underlined(shot).every((on, col) => on === expected[col]),
    );
    expect(underlined(right)).toEqual(expected);
    expect(rootOf(gpu).style.cursor).toBe("pointer");

    mouseAt(screenOf(gpu), "mousemove", cellPoint(gpu, 1, 0));
    await settle(gpu);
    const cleared = await snapUntil(gpu, (shot) => !underlined(shot).some(Boolean));
    expect(underlined(cleared).some(Boolean)).toBe(false);
    expect(rootOf(gpu).style.cursor).toBe("");
  });
});

/** Screenshot x-coordinate at the center of the scrollbar (2px from the right edge, 6px wide). */
function stripColumn(pane: Pane, width: number) {
  const rect = screenOf(pane).getBoundingClientRect();
  return Math.round(((rect.width - 5) / rect.width) * width);
}

describe("滚动条", () => {
  test("有历史时指针移入出现、移出消失", async (context) => {
    if (skip) return context.skip(skip);
    const gpu = await mount();
    mouseAt(rootOf(gpu), "mouseenter", { x: 0, y: 0 });
    await settle(gpu);
    const strip = (shot: Shot) => columnBrighter(shot, stripColumn(gpu, shot.width), BACKGROUND, 6);
    const shown = (shot: Shot) => strip(shot).some(Boolean);
    const right = await snapUntil(gpu, shown);
    // Only the thumb is drawn, at the bottom while pinned to the latest: no track above it, and outside the bar
    // (12px to the left) remains background.
    expect(strip(right).at(-8)).toBe(true);
    expect(
      strip(right)
        .slice(0, strip(right).length / 2)
        .some(Boolean),
    ).toBe(false);
    expect(
      columnBrighter(right, stripColumn(gpu, right.width) - 12, BACKGROUND, 6).some(Boolean),
    ).toBe(false);

    mouseAt(rootOf(gpu), "mouseleave", { x: 0, y: 0 });
    await settle(gpu);
    const hidden = await snapUntil(gpu, (shot) => !strip(shot).some(Boolean));
    expect(strip(hidden).some(Boolean)).toBe(false);
  });

  test("拖动滑块到顶看到最早的历史，拖回底部回到最新；不产生选区或输入", async (context) => {
    if (skip) return context.skip(skip);
    const gpu = await mount();
    const inputs: unknown[] = [];
    gpu.view.on("input", (input) => inputs.push(input));
    mouseAt(rootOf(gpu), "mouseenter", { x: 0, y: 0 });
    await settle(gpu);
    const rect = screenOf(gpu).getBoundingClientRect();
    const x = rect.right - 5;
    // When pinned to the bottom, thumb is at the bottom of the track: press 6px up from the bottom edge.
    const start = { x, y: rect.bottom - 6 };
    const scrollback = gpu.view.getScroll().scrollbackLength;
    expect(scrollback).toBe(SCROLLBACK);
    mouseAt(screenOf(gpu), "mousedown", start);
    mouseAt(document, "mousemove", { x, y: rect.top - 50 }, { buttons: 1 });
    mouseAt(document, "mouseup", { x, y: rect.top - 50 });
    expect(gpu.view.getScroll().offset).toBe(scrollback);
    await settle(gpu);
    // Viewport row 0 shows the earliest history line "L0": has ink.
    const top = await snapUntil(gpu, (shot) => ink(cellPixels(shot, GRID, 0, 0)) > INK_PRESENT);
    expect(ink(cellPixels(top, GRID, 0, 0))).toBeGreaterThan(INK_PRESENT);

    mouseAt(screenOf(gpu), "mousedown", { x, y: rect.top + 6 });
    mouseAt(document, "mousemove", { x, y: rect.bottom + 50 }, { buttons: 1 });
    mouseAt(document, "mouseup", { x, y: rect.bottom + 50 });
    expect(gpu.view.getScroll().offset).toBe(0);
    expect(gpu.view.getSelection()).toBe("");
    expect(inputs).toEqual([]);
  });
});

describe("回看历史", () => {
  test("回看时视口顶部画历史行、屏幕行下移、不画光标", async (context) => {
    if (skip) return context.skip(skip);
    const gpu = await mount();
    gpu.view.focus();
    gpu.view.scrollTo(4);
    await settle(gpu);
    const inked = (shot: Shot) =>
      Array.from({ length: GRID.rows }, (_, row) =>
        Array.from({ length: GRID.cols }, (_, col) =>
          ink(cellPixels(shot, GRID, col, row)) >= INK_PRESENT ? 1 : 0,
        ).join(""),
      );
    // Scrolled back 4 lines: viewport shows history L24-L27 and shifted screen lines L28, L29, 3 glyphs per row;
    // the rightmost 2 columns hold the scrollbar shown during scrollback (its thumb inks the last one), checked separately.
    const text = Array.from({ length: GRID.rows }, () => "111".padEnd(GRID.cols - 2, "0"));
    // 4 lines from bottom (28 history lines): thumb sits on the lower track -- absent in top 3 rows, present in bottom 2;
    // Leave row 4 unasserted because it can straddle the start of the thumb.
    const thumbAt = (rows: readonly string[]) => rows.map((row) => row.endsWith("1"));
    const lowerTrack = (thumb: readonly boolean[]) =>
      thumb.slice(0, 3).every((on) => !on) && thumb.slice(4).every(Boolean);
    const right = await snapUntil(gpu, (shot) => {
      const rows = inked(shot);
      return (
        rows.every((row, index) => row.slice(0, GRID.cols - 2) === text[index]) &&
        lowerTrack(thumbAt(rows))
      );
    });
    const rows = inked(right);
    expect(rows.map((row) => row.slice(0, GRID.cols - 2))).toEqual(text);
    const thumb = thumbAt(rows);
    expect(thumb.slice(0, 3)).toEqual([false, false, false]);
    expect(thumb.slice(4)).toEqual([true, true]);
    expect(hasColor(cellPixels(right, GRID, CURSOR.col, CURSOR.row), CURSOR_COLOR)).toBe(false);
  });
});

describe("光标", () => {
  afterEach(() => setBlinkTimers(undefined));

  test("闪烁：光标格亮暗交替，其余格子不变", async (context) => {
    if (skip) return context.skip(skip);
    // Swap the blink cadence to a manually driven fake timer: each tick toggles phase deterministically, and
    // screenshots wait until the frame reaches that phase instead of racing a real 530ms timer under load.
    const ticks: (() => void)[] = [];
    setBlinkTimers({
      start(tick) {
        ticks.push(tick);
        return () => ticks.splice(ticks.indexOf(tick), 1);
      },
    });
    const gpu = await mount(true);
    gpu.view.focus();
    await settle(gpu);
    expect(ticks).toHaveLength(1);
    const phase = (shot: Shot) => {
      const cursor = ground(cellPixels(shot, GRID, CURSOR.col, CURSOR.row));
      if (distance(cursor, CURSOR_COLOR) <= 2) return "on";
      if (distance(cursor, BACKGROUND) <= 2) return "off";
      return "other";
    };
    const reference = await snapUntil(gpu, (shot) => phase(shot) === "on");
    expect(phase(reference)).toBe("on");
    for (const expected of ["off", "on", "off"] as const) {
      for (const tick of ticks) tick();
      await settle(gpu);
      const shot = await snapUntil(gpu, (next) => phase(next) === expected);
      expect(phase(shot)).toBe(expected);
      // Backgrounds of all non-cursor cells remain unchanged.
      const others = groundOffenders(reference, shot, GRID, GROUND_LIMIT).filter(
        (entry) => !entry.startsWith(`(${CURSOR.col},${CURSOR.row})`),
      );
      expect(others).toEqual([]);
    }
  });
});

/** Bounding rect of the currently focused input element relative to the screen's top-left (candidate anchor). */
function focusedInputRect(pane: Pane) {
  const origin = screenOf(pane).getBoundingClientRect();
  const input = document.activeElement;
  if (!(input instanceof HTMLElement)) throw new Error("没有聚焦的输入元素");
  const rect = input.getBoundingClientRect();
  return {
    left: Math.round(rect.left - origin.left),
    top: Math.round(rect.top - origin.top),
    width: Math.round(rect.width),
    height: Math.round(rect.height),
  };
}

function cellRect(pane: Pane, col: number, row: number) {
  const { width, height } = pane.view.cellSize;
  return {
    left: Math.round(col * width),
    top: Math.round(row * height),
    width: Math.round(width),
    height: Math.round(height),
  };
}

describe("输入法预编辑", () => {
  test("预编辑串从光标格起画在后面的格子上（宽字符占 2 格），底色是窗格底色，确认后消失", async (context) => {
    if (skip) return context.skip(skip);
    const gpu = await mount();
    gpu.view.focus();
    await compose("中a");
    await settle(gpu);
    // The wide CJK character covers cols 2-3 and "a" is at col 4: all have foreground glyphs or underline; col 5 is unaffected.
    const covered = (shot: Shot) =>
      [2, 3, 4, 5].map((col) => hasColor(cellPixels(shot, GRID, col, CURSOR.row), FOREGROUND));
    const right = await snapUntil(gpu, (shot) => covered(shot).join() === "true,true,true,false");
    expect(covered(right)).toEqual([true, true, true, false]);
    for (const col of [2, 3, 4]) {
      const color = ground(cellPixels(right, GRID, col, CURSOR.row));
      expect(distance(color, BACKGROUND), `第 ${col} 列底色`).toBeLessThanOrEqual(GROUND_LIMIT);
    }
    // Existing content is not pushed down: the link line on row 4 stays intact.
    expect(ink(cellPixels(right, GRID, 0, 4))).toBeGreaterThan(INK_PRESENT);

    await commit("中a");
    await settle(gpu);
    const lit = (shot: Shot) =>
      [3, 4].map((col) => hasColor(cellPixels(shot, GRID, col, CURSOR.row), FOREGROUND));
    const after = await snapUntil(gpu, (shot) => !lit(shot).some(Boolean));
    expect(lit(after)).toEqual([false, false]);
  });
});

/** Key pressed during composition: Chromium sends real key events via CDP; WebKit synthesizes keyCode 229 (same as terminal-view's ime-commit). */
async function enterDuringComposition() {
  if (!isChromium) return;
  for (const type of ["rawKeyDown", "keyUp"] as const) {
    await cdp().send("Input.dispatchKeyEvent", {
      type,
      key: "Enter",
      code: "Enter",
      windowsVirtualKeyCode: 13,
    });
  }
}

describe("中文输入法验收（新渲染器）", () => {
  test("组合期间唯一输入框（候选框锚点）贴住光标格", async (context) => {
    if (skip) return context.skip(skip);
    const gpu = await mount();
    gpu.view.focus();
    await compose("ni");
    await settle(gpu);
    expect(focusedInputRect(gpu)).toEqual(cellRect(gpu, CURSOR.col, CURSOR.row));
  });

  test("选字回车只发出一次确认的文字，回车本身不发出", async (context) => {
    if (skip) return context.skip(skip);
    const gpu = await mount();
    const inputs: { kind: string; data: string }[] = [];
    // Key release events carry no bytes (encoder only emits them when programs request event types); ignore them.
    gpu.view.on("input", (input) => {
      if (input.key?.action !== "release") inputs.push({ kind: input.kind, data: input.data });
    });
    gpu.view.focus();
    await compose("n");
    await compose("ni");
    await enterDuringComposition();
    await commit("你");
    await userEvent.keyboard("a");
    expect(inputs).toEqual([
      { kind: "text", data: "你" },
      { kind: "key", data: "a" },
    ]);
  });
});

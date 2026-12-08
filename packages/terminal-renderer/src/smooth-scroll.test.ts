// Acceptance (SIGO-192): pixel-smooth scrollback scrolling -- when stopped mid-line, the screen shifts down by that many
// pixels, revealing the lower half of the previous history line at the top while the scrollbar stays in sync; search matches
// use Ghostty's default highlight color. Expected values come from the pre-scroll screenshot (same image translated) and
// Ghostty's default search-background (#FFE082).
import { afterEach, beforeAll, describe, expect, test } from "vitest";
import { page } from "vitest/browser";

import { cellPixels, distance, ground, hexToRgb, settle } from "./testing/interaction.ts";
import type { Rgb } from "./testing/interaction.ts";
import { PROBE_THEME, mountPane, nextFrames, prerequisites, shoot } from "./testing/panes.ts";
import type { Pane, Pixels } from "./testing/panes.ts";

const GRID = { cols: 30, rows: 6 } as const;
const MARKER_COLUMN = 16;
const HISTORY_MARKER: Rgb = [0xcb, 0x49, 0x91];
const SCREEN_MARKER: Rgb = [0x23, 0xbd, 0x87];

/** Marker placed outside the pixel-comparison region to verify which line appears at the top of the screenshot. */
function marker(color: Rgb) {
  return `\x1b[${MARKER_COLUMN + 1}G\x1b[48;2;${color.join(";")}m  \x1b[0m`;
}

/** 30 history lines (H00-H29) followed by 6 screen lines (S0-S5, cursor at the end of the last line). */
const SCREEN = [
  ...Array.from(
    { length: 30 },
    (_, index) =>
      `H${String(index).padStart(2, "0")} history${index === 29 ? marker(HISTORY_MARKER) : ""}`,
  ),
  ...Array.from(
    { length: 6 },
    (_, index) => `S${index} screen${index === 0 ? marker(SCREEN_MARKER) : ""}`,
  ),
].join("\r\n");

let skip: string | undefined;
const panes: Pane[] = [];

beforeAll(async () => {
  await page.viewport(1000, 600);
  skip = await prerequisites();
});

afterEach(() => {
  for (const pane of panes.splice(0)) pane.cleanup();
});

async function mount(): Promise<Pane> {
  const pane = await mountPane({
    ...GRID,
    appearance: { fontFamily: "monospace", fontSize: 16, theme: PROBE_THEME },
  });
  panes.push(pane);
  pane.write(SCREEN);
  await settle(pane);
  await snapAt(pane, SCREEN_MARKER, 0.5);
  return pane;
}

function canvasOf(pane: Pane): HTMLCanvasElement {
  const element = pane.host.querySelector("canvas");
  if (!element) throw new Error("视图里没有画布");
  return element;
}

const snap = (pane: Pane) => shoot(canvasOf(pane));

async function snapAt(pane: Pane, color: Rgb, row: number) {
  for (let attempt = 0; attempt < 10; attempt += 1) {
    await nextFrames(2);
    const image = await snap(pane);
    const x = Math.floor(((MARKER_COLUMN + 0.5) * image.width) / GRID.cols);
    const y = Math.floor((row * image.height) / GRID.rows);
    if (distance(pixel(image, x, y), color) <= 8) return image;
  }
  throw new Error("滚动样本的底色标记未在预期位置上屏。");
}

function wheel(pane: Pane, deltaY: number) {
  canvasOf(pane).dispatchEvent(
    new WheelEvent("wheel", {
      deltaY,
      deltaMode: WheelEvent.DOM_DELTA_PIXEL,
      bubbles: true,
      cancelable: true,
    }),
  );
}

function pixel(image: Pixels, x: number, y: number): Rgb {
  const at = (y * image.width + x) * 4;
  return [image.data[at] ?? 0, image.data[at + 1] ?? 0, image.data[at + 2] ?? 0];
}

/** Compare row y of `after` against row y - shift of `before` (left `width` pixels only) pixel by pixel; return count exceeding `limit`. */
function shiftedMismatch(before: Pixels, after: Pixels, shift: number, width: number, limit = 8) {
  let bad = 0;
  for (let y = shift; y < after.height; y++)
    for (let x = 0; x < width; x++)
      if (distance(pixel(after, x, y), pixel(before, x, y - shift)) > limit) bad += 1;
  return bad;
}

/** Maximum color distance from background across a band of pixel rows (whether ink is present). */
function bandInk(image: Pixels, top: number, bottom: number, width: number) {
  const base = hexToRgb(PROBE_THEME.background);
  let most = 0;
  for (let y = top; y < bottom; y++)
    for (let x = 0; x < width; x++) most = Math.max(most, distance(pixel(image, x, y), base));
  return most;
}

describe("平滑滚动", () => {
  test("停在两行之间：画面按像素整体下移，顶上露出上一行历史的下半截", async (context) => {
    if (skip) return context.skip(skip);
    const pane = await mount();
    const before = await snap(pane);
    const height = pane.view.cellSize.height;
    wheel(pane, -height * 0.5);
    await settle(pane);
    const after = await snapAt(pane, HISTORY_MARKER, 0.25);
    const scale = after.height / (GRID.rows * height);
    const shift = Math.round(height * 0.5 * scale);
    // Compare only the leftmost 12 cells (avoiding the scrollbar on the right).
    const width = Math.round(12 * pane.view.cellSize.width * scale);
    const total = (after.height - shift) * width;
    expect(shiftedMismatch(before, after, shift, width)).toBeLessThan(total * 0.01);
    // Top strip shows the lower half of the most recent history line (H29 history): contains ink.
    expect(bandInk(after, 0, shift, width)).toBeGreaterThan(48);
    expect(pane.view.getScroll().offset).toBe(0);
  });

  test("跨过整行后回到整行对齐的画面", async (context) => {
    if (skip) return context.skip(skip);
    const pane = await mount();
    const height = pane.view.cellSize.height;
    wheel(pane, -height * 0.5);
    await settle(pane);
    wheel(pane, -height * 0.5);
    await settle(pane);
    const whole = await snapAt(pane, HISTORY_MARKER, 0.5);
    pane.view.scrollTo(0);
    pane.view.scrollTo(1);
    await settle(pane);
    const direct = await snapAt(pane, HISTORY_MARKER, 0.5);
    expect(
      shiftedMismatch(
        direct,
        whole,
        0,
        whole.width - Math.round(20 * (whole.width / (GRID.cols * pane.view.cellSize.width))),
      ),
    ).toBe(0);
  });
});

describe("搜索高亮", () => {
  test("匹配格铺 Ghostty 默认的搜索底色（#FFE082）", async (context) => {
    if (skip) return context.skip(skip);
    const pane = await mount();
    // Bypass view search: push an overlay with matches directly (viewport row 5, cols 0-1).
    pane.renderer.overlay({
      history: null,
      selection: null,
      link: null,
      scrollbar: null,
      preedit: null,
      matches: { spans: Uint32Array.of(5, 0, 5, 1), active: -1 },
    });
    await settle(pane);
    // Worker has processed the overlay change. WebKit may still capture the previous frame first, so poll until both
    // cells match expectations; count screenshot rounds rather than wall clock (under load, expect.poll's 1s timeout
    // expires too early, whereas round count is unaffected).
    let worst = Number.POSITIVE_INFINITY;
    for (let attempt = 0; attempt < 30 && worst > 2; attempt += 1) {
      await nextFrames(2);
      const image = await snap(pane);
      worst = Math.max(
        distance(ground(cellPixels(image, GRID, 0, 5)), hexToRgb("#ffe082")),
        distance(ground(cellPixels(image, GRID, 4, 5)), hexToRgb(PROBE_THEME.background)),
      );
    }
    expect(worst).toBeLessThanOrEqual(2);
  });
});

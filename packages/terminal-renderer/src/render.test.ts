// Acceptance: read presented pixels cell by cell from the probe screen (ASCII, 16-color, 256-color, truecolor,
// styles, three cursor shapes, and unfocused hollow outline) against fixed expectations.
// After SIGO-187 removed the legacy renderer, side-by-side comparison is no longer used: background expectations come
// from the test theme (PROBE_THEME) and xterm 256-color definitions, foreground from the theme palette, and cursor
// from the theme cursor color. Color rules match legacy behavior: pure black background (palette 0 / 256-color 16)
// exposes the pane background, and inverse default colors swap to foreground-as-background (color.rs).
import { afterEach, beforeAll, describe, expect, test } from "vitest";
import { page } from "vitest/browser";

import {
  COLS,
  GROUND_LIMIT,
  INK_PRESENT,
  ROWS,
  distance,
  probeScreen,
  readCell,
} from "./testing/cells.ts";
import type { CellReading, Rgb } from "./testing/cells.ts";
import { PROBE_FONT, PROBE_THEME, mountPane, prerequisites, shoot } from "./testing/panes.ts";
import type { Pane, Pixels } from "./testing/panes.ts";

let skip: string | undefined;
const panes: Pane[] = [];

beforeAll(async () => {
  // Probe is 48 columns (~480 CSS px): widen viewport so the test iframe does not clip screenshots.
  await page.viewport(1200, 800);
  skip = await prerequisites();
});

afterEach(() => {
  for (const pane of panes.splice(0)) pane.cleanup();
});

function hex(value: string): Rgb {
  const n = Number.parseInt(value.slice(1), 16);
  return [(n >> 16) & 0xff, (n >> 8) & 0xff, n & 0xff];
}

const BACKGROUND = hex(PROBE_THEME.background);
const FOREGROUND = hex(PROBE_THEME.foreground);
const CURSOR = hex(PROBE_THEME.cursor);
const PALETTE = [
  PROBE_THEME.black,
  PROBE_THEME.red,
  PROBE_THEME.green,
  PROBE_THEME.yellow,
  PROBE_THEME.blue,
  PROBE_THEME.magenta,
  PROBE_THEME.cyan,
  PROBE_THEME.white,
  PROBE_THEME.brightBlack,
  PROBE_THEME.brightRed,
  PROBE_THEME.brightGreen,
  PROBE_THEME.brightYellow,
  PROBE_THEME.brightBlue,
  PROBE_THEME.brightMagenta,
  PROBE_THEME.brightCyan,
  PROBE_THEME.brightWhite,
].map(hex);

/** xterm 256 colors: 16-231 form a 6x6x6 cube (0, 95, 135, 175, 215, 255); 232-255 are grayscale 8 + 10n. */
function xterm256(index: number): Rgb {
  if (index >= 232) {
    const level = 8 + (index - 232) * 10;
    return [level, level, level];
  }
  const levels = [0, 95, 135, 175, 215, 255];
  const cube = index - 16;
  return [
    levels[Math.floor(cube / 36)] ?? 0,
    levels[Math.floor(cube / 6) % 6] ?? 0,
    levels[cube % 6] ?? 0,
  ];
}

/** Pure black background exposes the pane background (matching legacy renderer color rules). */
function shown(color: Rgb): Rgb {
  return color[0] === 0 && color[1] === 0 && color[2] === 0 ? BACKGROUND : color;
}

/** Expected backgrounds: (col, row) -> RGB; unlisted cells are not checked for background. */
function expectedGrounds(): Map<string, Rgb> {
  const grounds = new Map<string, Rgb>();
  for (let col = 0; col < COLS; col += 1) grounds.set(`${col},0`, BACKGROUND);
  // Row 2: 16-color backgrounds, two cells per color (hex digit and space).
  for (let index = 0; index < 16; index += 1) {
    const color = shown(PALETTE[index] ?? BACKGROUND);
    grounds.set(`${index * 2},2`, color);
    grounds.set(`${index * 2 + 1},2`, color);
  }
  // Row 4: 256-color backgrounds; row 6: truecolor backgrounds (255-r, 64, r).
  for (let col = 0; col < COLS; col += 1) {
    const index = col < 40 ? 16 + col * 5 : 232 + (col - 40) * 3;
    grounds.set(`${col},4`, shown(xterm256(index)));
    const r = Math.round((col / (COLS - 1)) * 255);
    grounds.set(`${col},6`, [255 - r, 64, r]);
  }
  // Row 7: "inverse" (cols 25-31) inverse default -> foreground as background; "red" (cols 39-41) inverse red -> red background.
  for (let col = 25; col <= 31; col += 1) grounds.set(`${col},7`, FOREGROUND);
  for (let col = 39; col <= 41; col += 1) grounds.set(`${col},7`, PALETTE[1] ?? BACKGROUND);
  // Blank row backgrounds.
  for (let col = 0; col < COLS; col += 1) {
    grounds.set(`${col},8`, BACKGROUND);
    grounds.set(`${col},10`, BACKGROUND);
    grounds.set(`${col},11`, BACKGROUND);
  }
  return grounds;
}

/** Cursor position: immediately after "$ cursor here" on the last content row. */
const CURSOR_AT = { col: 13, row: 9 } as const;

function read(image: Pixels, col: number, row: number): CellReading {
  const cellWidth = image.width / COLS;
  const cellHeight = image.height / ROWS;
  return readCell(
    image,
    Math.round(col * cellWidth),
    Math.round(row * cellHeight),
    Math.round((col + 1) * cellWidth),
    Math.round((row + 1) * cellHeight),
  );
}

async function mountProbe(cursorStyle: "block" | "bar" | "underline", focused: boolean) {
  const pane = await mountPane({
    cols: COLS,
    rows: ROWS,
    appearance: {
      fontFamily: PROBE_FONT,
      fontSize: 16,
      cursorBlink: false,
      cursorStyle,
      theme: PROBE_THEME,
    },
  });
  panes.push(pane);
  pane.write(probeScreen());
  await pane.settle();
  if (focused) {
    pane.view.focus();
    await pane.settle();
  }
  const canvas = pane.host.querySelector("canvas");
  if (!canvas) throw new Error("视图里没有画布");
  // Playwright WebKit: the first screenshot of a newly created WebGPU canvas on the page is always white; discard one shot first.
  await shoot(canvas);
  return shoot(canvas);
}

/** Cells failing expectations (background or ink mismatch). */
function offenders(image: Pixels): string[] {
  const out: string[] = [];
  for (const [key, color] of expectedGrounds()) {
    const [col = 0, row = 0] = key.split(",").map(Number);
    if (col === CURSOR_AT.col && row === CURSOR_AT.row) continue;
    const ground = read(image, col, row).ground;
    if (distance(ground, color) > GROUND_LIMIT)
      out.push(`(${col},${row}) 底色 ${ground.join(",")}，应为 ${color.join(",")}`);
  }
  // Row 0: all ASCII characters have foreground-colored ink (except spaces).
  const ascii = "ASCII The quick brown fox 0123456789 ~!@#$%^&*()";
  for (let col = 0; col < ascii.length; col += 1) {
    const cell = read(image, col, 0);
    const blank = ascii[col] === " ";
    if (blank && cell.farthest >= INK_PRESENT) out.push(`(${col},0) 空格有墨`);
    if (!blank && (!cell.ink || distance(cell.ink, FOREGROUND) > 48))
      out.push(`(${col},0) 字色 ${cell.ink?.map(Math.round).join(",") ?? "无墨"}`);
  }
  // Row 1: 16-color "Aa" glyphs whose ink matches the palette (skip index 0 since black ink on dark background has no contrast).
  for (let index = 1; index < 16; index += 1) {
    const expected = PALETTE[index] ?? FOREGROUND;
    for (const col of [index * 2, index * 2 + 1]) {
      const cell = read(image, col, 1);
      if (!cell.ink || distance(cell.ink, expected) > 48)
        out.push(
          `(${col},1) 字色 ${cell.ink?.map(Math.round).join(",") ?? "无墨"}，应近 ${expected.join(",")}`,
        );
    }
  }
  return out;
}

describe("探针画面按固定期望", () => {
  test("失焦：文字、16/256/真彩色、样式逐格合期望，光标是空心框", async (context) => {
    if (skip) return context.skip(skip);
    const image = await mountProbe("block", false);
    expect(offenders(image)).toEqual([]);
    const cursor = read(image, CURSOR_AT.col, CURSOR_AT.row);
    expect(distance(cursor.ground, BACKGROUND), "空心框里面是底色").toBeLessThanOrEqual(
      GROUND_LIMIT,
    );
    expect(cursor.ink && distance(cursor.ink, CURSOR), "空心框是光标色").toBeLessThanOrEqual(48);
  });

  test("聚焦：实心块光标铺光标色", async (context) => {
    if (skip) return context.skip(skip);
    const image = await mountProbe("block", true);
    expect(offenders(image)).toEqual([]);
    const cursor = read(image, CURSOR_AT.col, CURSOR_AT.row);
    expect(distance(cursor.ground, CURSOR)).toBeLessThanOrEqual(GROUND_LIMIT);
  });

  for (const style of ["bar", "underline"] as const) {
    test(`聚焦：${style} 光标只画一条光标色，格子底色不变`, async (context) => {
      if (skip) return context.skip(skip);
      const image = await mountProbe(style, true);
      expect(offenders(image)).toEqual([]);
      const cursor = read(image, CURSOR_AT.col, CURSOR_AT.row);
      expect(distance(cursor.ground, BACKGROUND)).toBeLessThanOrEqual(GROUND_LIMIT);
      expect(cursor.ink && distance(cursor.ink, CURSOR)).toBeLessThanOrEqual(48);
    });
  }
});

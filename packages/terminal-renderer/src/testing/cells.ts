// Cell-by-cell screenshot comparison (used by render.test since SIGO-182, extracted in SIGO-187 for multi-pane and WebGL2 fallback tests):
// checks background, ink, and cell mean color with thresholds and rationale documented on each constant.
// The probe screen covers ASCII, 16 / 256 / truecolor, text styles, and cursor.
import { expect } from "vitest";

import type { Pixels } from "./panes.ts";

export const COLS = 48;
export const ROWS = 12;
const ESC = "\x1b[";

export function probeScreen(): string {
  const lines: string[] = [];
  lines.push("ASCII The quick brown fox 0123456789 ~!@#$%^&*()");
  let fg = "";
  let bg = "";
  for (let index = 0; index < 16; index += 1) {
    const code = index < 8 ? 30 + index : 90 + index - 8;
    fg += `${ESC}${code}mAa`;
    bg += `${ESC}${code + 10}m${index.toString(16)} `;
  }
  lines.push(`${fg}${ESC}0m`, `${bg}${ESC}0m`);
  let fg256 = "";
  let bg256 = "";
  for (let col = 0; col < COLS; col += 1) {
    const index = col < 40 ? 16 + col * 5 : 232 + (col - 40) * 3;
    fg256 += `${ESC}38;5;${index}m@`;
    bg256 += `${ESC}48;5;${index}m `;
  }
  lines.push(`${fg256}${ESC}0m`, `${bg256}${ESC}0m`);
  let fgRgb = "";
  let bgRgb = "";
  for (let col = 0; col < COLS; col += 1) {
    const r = Math.round((col / (COLS - 1)) * 255);
    fgRgb += `${ESC}38;2;${r};${255 - r};128m%`;
    bgRgb += `${ESC}48;2;${255 - r};64;${r}m `;
  }
  lines.push(`${fgRgb}${ESC}0m`, `${bgRgb}${ESC}0m`);
  lines.push(
    `${ESC}1mbold${ESC}0m ${ESC}3mitalic${ESC}0m ${ESC}4munder${ESC}0m ${ESC}9mstrike${ESC}0m ` +
      `${ESC}7minverse${ESC}0m ${ESC}2mfaint${ESC}0m ${ESC}7;31mred${ESC}0m ${ESC}1;4;33mall${ESC}0m`,
  );
  lines.push("", "$ cursor here");
  return `${ESC}2J${ESC}H${lines.join("\r\n")}`;
}

export type Rgb = readonly [number, number, number];

function pixel(image: Pixels, x: number, y: number): Rgb {
  const at = (y * image.width + x) * 4;
  return [image.data[at] ?? 0, image.data[at + 1] ?? 0, image.data[at + 2] ?? 0];
}

export function distance(a: Rgb, b: Rgb): number {
  return Math.max(Math.abs(a[0] - b[0]), Math.abs(a[1] - b[1]), Math.abs(a[2] - b[2]));
}

export interface CellReading {
  /** Mean color across the entire cell. */
  readonly mean: Rgb;
  /** Most frequent pixel color: the cell background (or solid cursor color). */
  readonly ground: Rgb;
  /** Maximum color distance from background within the cell (whether ink is present and how dense it is). */
  readonly farthest: number;
  /** Mean color of "heavy ink" pixels (distance from background > 60% of farthest); undefined if no ink. */
  readonly ink: Rgb | undefined;
}

function mostCommon(image: Pixels, x0: number, y0: number, x1: number, y1: number): Rgb {
  const counts = new Map<number, number>();
  let best = 0;
  let bestCount = 0;
  for (let y = y0; y < y1; y += 1) {
    for (let x = x0; x < x1; x += 1) {
      const [r, g, b] = pixel(image, x, y);
      const key = (r << 16) | (g << 8) | b;
      const count = (counts.get(key) ?? 0) + 1;
      counts.set(key, count);
      if (count > bestCount) {
        best = key;
        bestCount = count;
      }
    }
  }
  return [(best >> 16) & 0xff, (best >> 8) & 0xff, best & 0xff];
}

export function readCell(
  image: Pixels,
  x0: number,
  y0: number,
  x1: number,
  y1: number,
): CellReading {
  const ground = mostCommon(image, x0, y0, x1, y1);
  const sum = [0, 0, 0];
  let farthest = 0;
  for (let y = y0; y < y1; y += 1) {
    for (let x = x0; x < x1; x += 1) {
      const color = pixel(image, x, y);
      sum[0] = (sum[0] ?? 0) + color[0];
      sum[1] = (sum[1] ?? 0) + color[1];
      sum[2] = (sum[2] ?? 0) + color[2];
      farthest = Math.max(farthest, distance(color, ground));
    }
  }
  const count = (x1 - x0) * (y1 - y0);
  const inkSum = [0, 0, 0];
  let inkCount = 0;
  if (farthest >= INK_PRESENT) {
    for (let y = y0; y < y1; y += 1) {
      for (let x = x0; x < x1; x += 1) {
        const color = pixel(image, x, y);
        if (distance(color, ground) < farthest * 0.6) continue;
        inkSum[0] = (inkSum[0] ?? 0) + color[0];
        inkSum[1] = (inkSum[1] ?? 0) + color[1];
        inkSum[2] = (inkSum[2] ?? 0) + color[2];
        inkCount += 1;
      }
    }
  }
  const average = (values: number[], total: number): Rgb => [
    (values[0] ?? 0) / total,
    (values[1] ?? 0) / total,
    (values[2] ?? 0) / total,
  ];
  return {
    mean: average(sum, count),
    ground,
    farthest,
    ink: inkCount ? average(inkSum, inkCount) : undefined,
  };
}

/**
 * Compare two screenshots cell by cell:
 * - Background (most frequent pixel color in cell): 16 / 256 / truecolor background, inverse video, exposed default surface background, solid cursor.
 * - Heavy ink mean color (foreground) and cell mean color (glyph weight). Since SIGO-184, the new renderer rasterizes glyphs via the Rust font stack
 *   independently of the browser, so Chromium and WebKit share the same thresholds (in SIGO-182 WebKit Worker canvas could not disable CoreText bolding,
 *   so only backgrounds were compared). Swash and browser Canvas 2D are different rasterizers whose antialiasing differs on thin horizontal strokes
 *   (e.g. the horizontal bar of T), so the ink threshold is relaxed accordingly.
 */
export interface CellComparison {
  readonly worstMean: number;
  readonly worstGround: number;
  readonly worstInk: number;
  readonly offenders: string[];
}

export function compareCells(
  left: Pixels,
  right: Pixels,
  cols: number = COLS,
  rows: number = ROWS,
): CellComparison {
  expect([right.width, right.height], "两边画布像素尺寸应相同").toEqual([left.width, left.height]);
  const cellWidth = left.width / cols;
  const cellHeight = left.height / rows;
  let worstMean = 0;
  let worstGround = 0;
  let worstInk = 0;
  const offenders: string[] = [];
  for (let row = 0; row < rows; row += 1) {
    for (let col = 0; col < cols; col += 1) {
      const box = [
        Math.round(col * cellWidth),
        Math.round(row * cellHeight),
        Math.round((col + 1) * cellWidth),
        Math.round((row + 1) * cellHeight),
      ] as const;
      const a = readCell(left, ...box);
      const b = readCell(right, ...box);
      const mean = distance(a.mean, b.mean);
      const ground = distance(a.ground, b.ground);
      // Ink on one side only: count as a mismatch only when one side has heavy ink and the other is nearly empty (faint ink near the threshold may cross on just one side).
      const ink =
        a.ink && b.ink
          ? distance(a.ink, b.ink)
          : Math.max(a.farthest, b.farthest) >= INK_STRONG &&
              Math.min(a.farthest, b.farthest) < INK_PRESENT / 2
            ? 255
            : 0;
      worstMean = Math.max(worstMean, mean);
      worstGround = Math.max(worstGround, ground);
      worstInk = Math.max(worstInk, ink);
      if (ground > GROUND_LIMIT || ink > INK_LIMIT || mean > MEAN_LIMIT) {
        offenders.push(
          `(${col},${row}) 底色差 ${ground.toFixed(0)}，墨色差 ${ink.toFixed(0)}，平均色差 ${mean.toFixed(1)}`,
        );
      }
    }
  }
  return { worstMean, worstGround, worstInk, offenders };
}

/**
 * Max background RGB delta: identical colors should match value-for-value, with 2 allowed for compositing rounding.
 * A wrong color (one step in the 256-color cube is 40, missing inverse swap, or unexposed default background) far exceeds this.
 */
export const GROUND_LIMIT = 2;
/**
 * Max ink color delta: mean of heavy ink pixels, with antialiased edges filtered by the 60% threshold.
 * Measured max difference between the two rasterizers is 29 on thin horizontal strokes (horizontal bar of T),
 * while same-color glyphs stay in single digits; wrong glyph colors differ by tens or hundreds (40+ for a 256-color step, across a whole run of cells).
 */
const INK_LIMIT = 36;
/** Ink detection threshold: cells whose farthest pixel is within this distance from background are treated as blank. */
export const INK_PRESENT = 48;
/** Heavy ink threshold: if one side reaches this while the other has almost no ink, a glyph was missed or spuriously drawn. */
const INK_STRONG = 96;
/** Max cell mean color delta: nearly identical when glyph weight matches (measured max 2). */
const MEAN_LIMIT = 6;

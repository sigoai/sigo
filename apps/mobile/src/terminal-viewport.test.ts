import { describe, expect, test } from "vitest";

import { viewportSize, type CellMetrics } from "./terminal-viewport.ts";

// Simulate the native worst case (measured 55x35 -> 34 rows on iOS Simulator): RN snaps sizes to
// physical pixels and may round down on exact half-pixels; stored as float32, then Ghostty floors by physical pixels to compute rows/cols.
function nativeGrid(size: { width: number; height: number }, cell: CellMetrics) {
  const scale = 1 / cell.pixel;
  const snap = (points: number) => Math.fround(Math.ceil(points * scale - 0.5) / scale);
  const pixels = (points: number) => Math.floor(snap(points) * scale);
  const cellWidthPx = Math.round(cell.cellWidth * scale);
  const cellHeightPx = Math.round(cell.cellHeight * scale);
  return {
    cols: Math.floor(pixels(size.width) / cellWidthPx),
    rows: Math.floor(pixels(size.height) / cellHeightPx),
  };
}

const devices: [string, CellMetrics][] = [
  ["@3x (iPhone)", { cellWidth: 8, cellHeight: 53 / 3, pixel: 1 / 3 }],
  ["@2x", { cellWidth: 7.5, cellHeight: 17.5, pixel: 1 / 2 }],
  ["Android 2.625x", { cellWidth: 21 / 2.625, cellHeight: 46 / 2.625, pixel: 1 / 2.625 }],
];

describe("terminal viewport size", () => {
  test.each(devices)("%s: preserves requested grid after physical pixel snapping", (_, cell) => {
    for (let cols = 2; cols <= 220; cols += 1) {
      for (const rows of [1, 5, 24, 34, 35, 39, 40, 120]) {
        expect(nativeGrid(viewportSize({ cols, rows }, cell), cell)).toEqual({ cols, rows });
      }
    }
  });

  test("rejects sizes exceeding device rendering limits", () => {
    expect(() =>
      viewportSize({ cols: 5000, rows: 5000 }, { cellWidth: 8, cellHeight: 53 / 3, pixel: 1 / 3 }),
    ).toThrow("Terminal size exceeds device rendering limits.");
  });
});

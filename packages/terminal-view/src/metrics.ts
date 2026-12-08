import type { CellMetrics } from "./pointer/paint.ts";

/**
 * Measure cell dimensions (CSS pixels): cell metrics source for the external renderer (SIGO-187).
 * Uses the same algorithm as the existing CanvasRenderer measureFont (measure "M" width, ascent, descent;
 * line height = ceil(ascent + descent) + 2; baseline = ceil(ascent) + 1) so grid, pointer conversion,
 * and input box position match pixel-for-pixel across both paths; font stack metric changes (e.g. Ghostty line height) are separate.
 */
export function measureCell(fontFamily: string, fontSize: number): CellMetrics {
  const context = document.createElement("canvas").getContext("2d");
  if (!context) throw new Error("Could not get 2D canvas context to measure cell");
  context.font = `${fontSize}px ${fontFamily}`;
  const probe = context.measureText("M");
  const ascent = probe.actualBoundingBoxAscent || fontSize * 0.8;
  const descent = probe.actualBoundingBoxDescent || fontSize * 0.2;
  return {
    width: Math.ceil(probe.width),
    height: Math.ceil(ascent + descent) + 2,
    baseline: Math.ceil(ascent) + 1,
  };
}

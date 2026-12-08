import type { TerminalGrid } from "@sigo/terminals/contract";

export interface CellMetrics {
  cellWidth: number;
  cellHeight: number;
  /** Points per physical pixel (1 / screen scale). */
  pixel: number;
}

export function viewportSize(grid: TerminalGrid, metrics: CellMetrics) {
  // Reserve an extra half-cell margin: RN physical-pixel snapping, float32 storage, and native
  // floor truncation can each lose sub-pixel fractions (a half-pixel margin caused 55x35 to become 34 rows), while staying under one full extra row.
  const width = (grid.cols + 0.5) * metrics.cellWidth;
  const height = (grid.rows + 0.5) * metrics.cellHeight;
  if (
    width / metrics.pixel > 8192 ||
    height / metrics.pixel > 8192 ||
    (width * height) / (metrics.pixel * metrics.pixel) > 40_000_000
  ) {
    throw new Error("Terminal size exceeds device rendering limits.");
  }
  return { width, height };
}

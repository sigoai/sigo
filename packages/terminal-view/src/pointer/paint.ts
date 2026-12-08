// Paint interface required by the pointer layer (SIGO-187): cell metrics and passing selection and hovered link to the paint surface.
// The existing CanvasRenderer reads both and draws them itself; for the external renderer (Rust renderer in a Worker), the view converts
// the same state into an interactive overlay and pushes it, so these two methods are no-ops.
import type { SelectionRenderTarget } from "./selection.ts";

/** Hovered link range (viewport cell coordinates, closed column interval). */
export interface HoveredLinkRange {
  readonly startX: number;
  readonly startY: number;
  readonly endX: number;
  readonly endY: number;
}

export interface CellMetrics {
  readonly width: number;
  readonly height: number;
  readonly baseline: number;
}

export interface PointerPaint {
  getMetrics(): CellMetrics;
  setHoveredLinkRange(range: HoveredLinkRange | null): void;
  setSelection(target: SelectionRenderTarget): void;
}

/** Selection and links are drawn by the external renderer from the overlay; the pointer layer only needs cell metrics, so these two methods are no-ops. */
export function metricsOnlyPaint(cell: () => CellMetrics): PointerPaint {
  return {
    getMetrics: cell,
    setHoveredLinkRange: () => {},
    setSelection: () => {},
  };
}

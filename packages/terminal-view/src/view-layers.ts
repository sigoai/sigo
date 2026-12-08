// Interaction layers and chrome around the screen (SIGO-185): push selection, hovered link, scrollbar, preedit, prediction, and scrollback search to the renderer as a whole,
// skipping the push when unchanged from the previous frame.
import { buildOverlay, sameOverlay } from "./external-overlay.ts";
import type { Preedit } from "./input/backend.ts";
import type {
  ExternalRendererOverlay,
  ExternalTerminalRenderer,
  TerminalModel,
  TerminalPrediction,
} from "./model.ts";
import type { ViewportLink } from "./pointer/link-hover.ts";
import type { CellMetrics } from "./pointer/paint.ts";
import type { ViewportSelection } from "./pointer/selection.ts";

/** View state for one frame: holds all inputs needed by layers so layers never read back from the view. */
export interface LayerFrame {
  readonly terminal: TerminalModel;
  readonly cols: number;
  readonly rows: number;
  readonly cell: CellMetrics;
  readonly offset: number;
  /** Sub-line scroll (SIGO-192): fractional rows scrolled up beyond `offset` (0 <= fraction < 1). */
  readonly fraction: number;
  readonly selection: ViewportSelection | null;
  readonly link: ViewportLink | null;
  /** Preedit string during composition; null when not composing. */
  readonly preedit: Preedit | null;
  /** Search matches inside the viewport (viewport coordinates). */
  readonly matches: { readonly spans: Uint32Array; readonly active: number } | null;
}

export class ViewLayers {
  readonly #renderer: ExternalTerminalRenderer;
  /** Last interaction overlay pushed to the renderer (skipped if unchanged). */
  #overlay: ExternalRendererOverlay | undefined;
  /** Local echo prediction (SIGO-191, computed by host): pushed to renderer with interaction overlay. */
  #prediction: TerminalPrediction | null = null;
  /** Latest frame scrollbar opacity (reused for out-of-frame overlay pushes). */
  #scrollbarOpacity = 0;

  constructor(renderer: ExternalTerminalRenderer) {
    this.#renderer = renderer;
  }

  setPrediction(prediction: TerminalPrediction | null): void {
    this.#prediction = prediction;
  }

  /** Sample scrollbar opacity from the pointer layer once per frame; out-of-frame pushes reuse this value. */
  nextScrollbarOpacity(opacity: number): void {
    this.#scrollbarOpacity = opacity;
  }

  /** Push the interaction overlay to the renderer as a whole; skip if identical to the last push. */
  publish(frame: LayerFrame, force = false): void {
    const { width, height } = frame.cell;
    const cursor = frame.terminal.getCursor();
    const next = buildOverlay({
      terminal: frame.terminal,
      cols: frame.cols,
      rows: frame.rows,
      offset: frame.offset,
      cellWidth: width,
      cellHeight: height,
      selection: frame.selection,
      link: frame.link,
      scrollbarOpacity: this.#scrollbarOpacity,
      preedit: frame.preedit && {
        value: frame.preedit,
        col: cursor.x,
        row: cursor.y + frame.offset,
      },
      prediction: this.#prediction,
      fraction: frame.fraction,
      matches: frame.matches,
    });
    if (!force && this.#overlay && sameOverlay(this.#overlay, next)) return;
    this.#overlay = next;
    this.#renderer.overlay(next);
  }
}

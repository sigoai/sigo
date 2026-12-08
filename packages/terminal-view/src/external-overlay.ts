// Interactive overlay for external renderers (SIGO-185): packs view-owned selection, hovered link, scrollbar, preedit, and scrollback position into
// `ExternalRendererOverlay`. See model.ts for encoding; Rust decoding lives in
// packages/terminal-renderer/crates/renderer/src/overlay.rs - keep both sides in sync when changing either.
import type { Preedit } from "./input/backend.ts";
import { layoutPreedit } from "./input/preedit-layout.ts";
import type {
  ExternalRendererOverlay,
  TerminalCell,
  TerminalModel,
  TerminalPrediction,
} from "./model.ts";
import type { ViewportLink } from "./pointer/link-hover.ts";
import { scrollbarGeometry } from "./pointer/scrollbar.ts";
import type { ViewportSelection } from "./pointer/selection.ts";

export interface OverlayInput {
  readonly terminal: TerminalModel;
  readonly cols: number;
  readonly rows: number;
  readonly offset: number;
  readonly cellWidth: number;
  readonly cellHeight: number;
  readonly selection: ViewportSelection | null;
  readonly link: ViewportLink | null;
  /** Scrollbar opacity for this frame (0 skips drawing). */
  readonly scrollbarOpacity: number;
  /** Active IME preedit string and cursor cell; null when not composing. */
  readonly preedit: { readonly value: Preedit; readonly col: number; readonly row: number } | null;
  /** Local predictive echo (SIGO-191); omitted while scrolled back. */
  readonly prediction?: TerminalPrediction | null;
  /** Sub-row scroll (SIGO-192): fractional rows scrolled upward beyond `offset` (0 <= fraction < 1). */
  readonly fraction?: number;
  /** Search matches within the viewport (SIGO-192, already converted to viewport coordinates). */
  readonly matches?: { readonly spans: Uint32Array; readonly active: number } | null;
}

function rgb(r: number, g: number, b: number): number {
  return ((r & 0xff) << 16) | ((g & 0xff) << 8) | (b & 0xff);
}

/** Text of one history cell: trailing cell of a wide character and empty cells carry no text. */
function historyText(terminal: TerminalModel, line: number, col: number, cell: TerminalCell) {
  if (cell.width === 0 || cell.codepoint === 0) return "";
  if (cell.grapheme_len > 0) return terminal.getScrollbackGraphemeString(line, col);
  return String.fromCodePoint(cell.codepoint);
}

function codePoints(text: string): number {
  let count = 0;
  for (const _ of text) count += 1;
  return count;
}

/** Resting between two rows (sub-row scroll): push one extra row above the viewport. */
function between(input: OverlayInput): boolean {
  return (input.fraction ?? 0) > 0;
}

/**
 * Top `rows` of scrollback in the viewport (matches CanvasRenderer: row t is history row `length - offset + t`). With sub-row scroll (SIGO-192),
 * includes one extra row above viewport row 0.
 */
function packHistory(input: OverlayInput): ExternalRendererOverlay["history"] {
  const above = between(input) ? 1 : 0;
  const rows = Math.min(input.offset, input.rows) + above;
  if (rows <= 0) return null;
  const { terminal, cols } = input;
  const cells = new Uint32Array(rows * cols * 3);
  let text = "";
  const first = terminal.getScrollbackLength() - input.offset - above;
  for (let row = 0; row < rows; row++) {
    const line = first + row;
    const source = line >= 0 ? terminal.getScrollbackLine(line) : null;
    for (let col = 0; col < cols; col++) {
      const index = (row * cols + col) * 3;
      const cell = source?.[col];
      if (!cell) {
        // Draw blank cells for missing rows (still being fetched by model) and mismatched trailing columns.
        cells[index + 2] = 1 << 8;
        continue;
      }
      const glyph = historyText(terminal, line, col, cell);
      text += glyph;
      cells[index] = rgb(cell.fg_r, cell.fg_g, cell.fg_b);
      cells[index + 1] = rgb(cell.bg_r, cell.bg_g, cell.bg_b);
      cells[index + 2] = (cell.flags & 0xff) | (cell.width << 8) | (codePoints(glyph) << 16);
    }
  }
  return { rows, cols, cells, text };
}

function packPreedit(input: OverlayInput): ExternalRendererOverlay["preedit"] {
  const { preedit } = input;
  if (!preedit?.value.text) return null;
  const layout = layoutPreedit(preedit.value, {
    col: preedit.col,
    row: preedit.row,
    cols: input.cols,
  });
  const cells = new Uint32Array(layout.length * 3);
  let text = "";
  layout.forEach((cell, index) => {
    cells[index * 3] = cell.col;
    cells[index * 3 + 1] = cell.row;
    cells[index * 3 + 2] =
      cell.width | (Number(cell.selected) << 8) | (codePoints(cell.text) << 16);
    text += cell.text;
  });
  return { cells, text };
}

/** Encode predicted characters per cell `[col, row, width | charCount << 16]` (host only predicts narrow chars, width is always 1). */
function packPrediction(
  input: OverlayInput,
): NonNullable<ExternalRendererOverlay["prediction"]> | null {
  const { prediction } = input;
  if (!prediction?.cells.length || input.offset > 0) return null;
  const cells = new Uint32Array(prediction.cells.length * 3);
  let text = "";
  prediction.cells.forEach((cell, index) => {
    cells[index * 3] = cell.col;
    cells[index * 3 + 1] = cell.row;
    cells[index * 3 + 2] = 1 | (codePoints(cell.text) << 16);
    text += cell.text;
  });
  return { cells, text, cursor: prediction.cursor && { ...prediction.cursor } };
}

function scrollbar(input: OverlayInput): ExternalRendererOverlay["scrollbar"] {
  if (input.scrollbarOpacity <= 0) return null;
  const geometry = scrollbarGeometry(
    input.cols * input.cellWidth,
    input.rows * input.cellHeight,
    input.rows,
    input.terminal.getScrollbackLength(),
    input.offset,
  );
  return {
    left: geometry.barLeft,
    trackTop: geometry.trackTop,
    trackHeight: geometry.trackHeight,
    thumbTop: geometry.thumbTop,
    thumbHeight: geometry.thumbHeight,
    opacity: input.scrollbarOpacity,
    scrolled: input.offset > 0,
  };
}

export function buildOverlay(input: OverlayInput): ExternalRendererOverlay {
  return {
    history: packHistory(input),
    selection: input.selection && { ...input.selection },
    // Hover state is cleared after scroll: skip drawing if it has scrolled out of the viewport.
    link:
      input.link && input.link.row >= 0 && input.link.row < input.rows ? { ...input.link } : null,
    scrollbar: scrollbar(input),
    preedit: packPreedit(input),
    prediction: packPrediction(input),
    scroll: between(input) ? (input.fraction ?? 0) * input.cellHeight : 0,
    offset: input.offset,
    matches: input.matches ?? null,
  };
}

function sameWords(a: Uint32Array, b: Uint32Array): boolean {
  if (a.length !== b.length) return false;
  for (let index = 0; index < a.length; index++) if (a[index] !== b[index]) return false;
  return true;
}

function samePacked(
  a: { readonly cells: Uint32Array; readonly text: string } | null,
  b: { readonly cells: Uint32Array; readonly text: string } | null,
): boolean {
  if (!a || !b) return a === b;
  return a.text === b.text && sameWords(a.cells, b.cells);
}

function sameFields<T extends object>(a: T | null, b: T | null): boolean {
  if (!a || !b) return a === b;
  return (Object.keys(a) as (keyof T)[]).every((key) => a[key] === b[key]);
}

/** Whether two overlays produce the same visual output (skip sending if unchanged to avoid an extra message per frame). */
export function sameOverlay(a: ExternalRendererOverlay, b: ExternalRendererOverlay): boolean {
  return (
    a.history?.rows === b.history?.rows &&
    a.history?.cols === b.history?.cols &&
    samePacked(a.history, b.history) &&
    samePacked(a.preedit, b.preedit) &&
    samePacked(a.prediction ?? null, b.prediction ?? null) &&
    sameFields(a.prediction?.cursor ?? null, b.prediction?.cursor ?? null) &&
    sameFields(a.selection, b.selection) &&
    sameFields(a.link, b.link) &&
    sameFields(a.scrollbar, b.scrollbar) &&
    (a.scroll ?? 0) === (b.scroll ?? 0) &&
    (a.offset ?? 0) === (b.offset ?? 0) &&
    sameMatches(a.matches ?? null, b.matches ?? null)
  );
}

function sameMatches(
  a: { readonly spans: Uint32Array; readonly active: number } | null,
  b: { readonly spans: Uint32Array; readonly active: number } | null,
): boolean {
  if (!a || !b) return a === b;
  return a.active === b.active && sameWords(a.spans, b.spans);
}

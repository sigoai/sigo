import { CELL_WORDS, EXTRA_WORDS, INFO, STYLE, WIDTH, cellWidth, decodeExtras } from "./layout.ts";
import { frameMode } from "./modes.ts";
import type { VtFrame } from "./vt.ts";

export interface FlowGlyph {
  readonly text: string;
  readonly columns: 1 | 2;
  readonly foreground: number;
  readonly background: number;
  readonly style: number;
  readonly link?: string;
}

export interface FlowLine {
  readonly text: string;
}

export interface FlowRow {
  readonly line: number;
  readonly startColumn: number;
  readonly glyphs: readonly FlowGlyph[];
}

export interface TerminalFlow {
  readonly lines: readonly FlowLine[];
  readonly rows: readonly FlowRow[];
}

export interface FlowSourceRow {
  readonly wrapped: boolean;
  readonly glyphs: readonly FlowGlyph[];
}

const visibleBlankStyles = STYLE.inverse | STYLE.underline | STYLE.strikethrough | STYLE.overline;

function readFlowGlyphs(frame: VtFrame, row: number, extras: ReturnType<typeof decodeExtras>) {
  const glyphs: FlowGlyph[] = [];
  let linkIndex = 0;
  let lastVisible = 0;
  for (let x = 0; x < frame.cols; x += 1) {
    const offset = (row * frame.cols + x) * CELL_WORDS;
    const codepoint = frame.cells[offset] ?? 0;
    const foreground = frame.cells[offset + 1] ?? 0;
    const background = frame.cells[offset + 2] ?? 0;
    const style = frame.cells[offset + 3] ?? 0;
    const width = cellWidth(style);
    if (width === WIDTH.spacerHead || width === WIDTH.spacerTail) continue;

    while (linkIndex < extras.links.length && extras.links[linkIndex]!.xEnd < x) linkIndex += 1;
    const link = extras.links[linkIndex];
    const uri = link && link.x <= x ? link.uri : undefined;
    glyphs.push({
      text: String.fromCodePoint(codepoint || 32, ...(extras.graphemes.get(x) ?? [])),
      columns: width === WIDTH.wide ? 2 : 1,
      foreground,
      background,
      style,
      ...(uri !== undefined && { link: uri }),
    });
    if (codepoint !== 0 || background !== 0 || (style & visibleBlankStyles) !== 0 || uri) {
      lastVisible = glyphs.length;
    }
  }
  if (!extras.wrapped) glyphs.length = lastVisible;
  return glyphs;
}

function wrapFlowLine(
  rows: FlowRow[],
  glyphs: readonly FlowGlyph[],
  line: number,
  columns: number,
): void {
  let current: FlowGlyph[] = [];
  let startColumn = 0;
  let occupied = 0;
  for (const glyph of glyphs) {
    if (occupied > 0 && occupied + glyph.columns > columns) {
      rows.push({ line, startColumn, glyphs: current });
      startColumn += occupied;
      occupied = 0;
      current = [];
    }
    current.push(glyph);
    occupied += glyph.columns;
  }
  rows.push({ line, startColumn, glyphs: current });
}

/** Project ordered source rows whose glyphs and soft wraps come from a single capture. */
export function projectFlowRows(
  source: Iterable<FlowSourceRow>,
  columns: number,
): TerminalFlow | undefined {
  if (!Number.isSafeInteger(columns) || columns < 1) return undefined;

  const logical: FlowGlyph[][] = [];
  let current: FlowGlyph[] = [];
  let lastContentLine = 0;
  for (const row of source) {
    for (const glyph of row.glyphs) current.push(glyph);
    if (row.wrapped) continue;
    logical.push(current);
    if (current.length > 0) lastContentLine = logical.length;
    current = [];
  }
  if (current.length > 0) {
    logical.push(current);
    lastContentLine = logical.length;
  }
  logical.length = lastContentLine;
  const rows: FlowRow[] = [];
  const lines = logical.map((glyphs, line) => {
    wrapFlowLine(rows, glyphs, line, columns);
    return { text: glyphs.map((glyph) => glyph.text).join("") };
  });
  return { lines, rows };
}

/**
 * Rewrap a complete Ghostty capture for presentation while its parser stays at the source grid.
 * Callers must confirm that the program uses flowing output, including when it uses the main
 * screen. Unknown layouts use the grid. Copy uses logical lines, without display wrap newlines.
 */
export function projectTerminalFlow(
  frame: VtFrame,
  columns: number,
  layout: "flow" | "grid",
): TerminalFlow | undefined {
  if (
    layout !== "flow" ||
    !frame.full ||
    !Number.isSafeInteger(columns) ||
    columns < 1 ||
    frame.info[INFO.altScreen] ||
    frame.info[INFO.placements] ||
    frameMode(frame.info, 9) ||
    frameMode(frame.info, 1000) ||
    frameMode(frame.info, 1002) ||
    frameMode(frame.info, 1003)
  ) {
    return undefined;
  }

  const source: FlowSourceRow[] = [];
  for (let row = 0; row < frame.rows; row += 1) {
    const extras = decodeExtras(frame.extras, row * EXTRA_WORDS);
    if (extras.truncated) return undefined;
    source.push({ wrapped: extras.wrapped, glyphs: readFlowGlyphs(frame, row, extras) });
  }
  return projectFlowRows(source, columns);
}

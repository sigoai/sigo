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

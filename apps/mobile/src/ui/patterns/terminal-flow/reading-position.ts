import type { TerminalFlow } from "@sigo/terminal-vt/flow";

interface Anchor {
  readonly line: number;
  readonly column: number;
  readonly fraction: number;
}

export interface FlowReadingPosition {
  readonly flow: TerminalFlow;
  /** Undefined means the reader is following the live edge. */
  readonly anchor: Anchor | undefined;
}

function lineKeys(flow: TerminalFlow) {
  const widths = flow.lines.map(() => "");
  for (const row of flow.rows) {
    widths[row.line] += row.glyphs.map((glyph) => glyph.columns).join("");
  }
  return flow.lines.map((line, index) => `${widths[index]}:${line.text}`);
}

function overlapShift(previous: readonly string[], next: readonly string[]) {
  if (previous.every((key, index) => key === next[index])) return 0;
  const positions = new Map<string, number[]>();
  for (const [index, key] of next.entries()) {
    if (key === ":") continue;
    const indices = positions.get(key);
    if (indices) indices.push(index);
    else positions.set(key, [index]);
  }
  const matches = new Map<number, number>();
  for (const [index, key] of previous.entries()) {
    for (const candidate of positions.get(key) ?? []) {
      const shift = candidate - index;
      matches.set(shift, (matches.get(shift) ?? 0) + 1);
    }
  }

  // A suffix of the old retained window can be the prefix of the next one.
  // Score aligned neighbors together so a repeated prompt never picks an arbitrary copy.
  let shift: number | undefined;
  let best = 0;
  for (const [candidate, score] of matches) {
    if (score > best) {
      shift = candidate;
      best = score;
    } else if (score === best) {
      shift = undefined;
    }
  }
  return shift;
}

function matchesGrowingTail(
  previous: TerminalFlow,
  next: TerminalFlow,
  oldLine: number,
  newLine: number,
) {
  if (oldLine !== previous.lines.length - 1) return false;
  const oldGlyphs = previous.rows
    .filter((row) => row.line === oldLine)
    .flatMap((row) => row.glyphs);
  const newGlyphs = next.rows.filter((row) => row.line === newLine).flatMap((row) => row.glyphs);
  return (
    oldGlyphs.length > 0 &&
    oldGlyphs.every((glyph, index) => {
      const nextGlyph = newGlyphs[index];
      return glyph.text === nextGlyph?.text && glyph.columns === nextGlyph.columns;
    })
  );
}

export function restoreFlowAnchor(
  position: FlowReadingPosition | undefined,
  flow: TerminalFlow,
): Anchor | undefined {
  const anchor = position?.anchor;
  if (!anchor || position.flow === flow || flow.lines.length === 0) return anchor;

  const previous = lineKeys(position.flow);
  const next = lineKeys(flow);
  const shift = overlapShift(previous, next);
  if (shift !== undefined) {
    const line = anchor.line + shift;
    if (
      next[line] !== undefined &&
      (previous[anchor.line] === next[line] ||
        matchesGrowingTail(position.flow, flow, anchor.line, line))
    ) {
      return { ...anchor, line };
    }
    for (let distance = 1; distance < previous.length; distance += 1) {
      for (const near of [anchor.line + distance, anchor.line - distance]) {
        if (previous[near] !== undefined && previous[near] === next[near + shift]) {
          return { line: near + shift, column: 0, fraction: 0 };
        }
      }
    }
  } else if (previous.length === 1 && matchesGrowingTail(position.flow, flow, 0, 0)) {
    return anchor;
  }

  // Exact identity cannot be recovered after the entire retained window is replaced.
  return { line: 0, column: 0, fraction: 0 };
}

export function readingRow(flow: TerminalFlow, anchor: Anchor) {
  const next = flow.rows.findIndex(
    (row) =>
      row.line > anchor.line || (row.line === anchor.line && row.startColumn > anchor.column),
  );
  return next === -1 ? flow.rows.length - 1 : Math.max(0, next - 1);
}

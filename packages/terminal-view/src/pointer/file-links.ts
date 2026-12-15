import type { TerminalModel } from "../model.ts";
import type { TerminalFileLink } from "../view-api.ts";
import { cellText, lineAt, type CellPoint } from "./cells.ts";

// Consume quoted fields and URI tokens before looking for a path.
// URI token boundaries are broader than the set of clickable web URLs.
// A fullwidth colon can introduce a path without intervening whitespace.
const FIELD_START =
  /(?:^|[\s=([{<\uFF1A])(?:(["'`])|([a-z][a-z\d+.-]*:[^\s"'`]+)|((?:~?|[\p{L}\p{N}._-]+)\/(?!\/)))/giu;
const PATH_PREFIX = /^(?:~?|[\p{L}\p{N}._-]+)\/(?!\/)/u;
const PATH_BREAK = /\p{Cc}|\s+(?=(?:~?\/|\.{1,2}\/|["'`]))/u;
const CLOSERS: Readonly<Record<string, string>> = { "(": ")", "[": "]", "{": "}", "<": ">" };
const MAX_COLUMNS = 4096;
const MAX_HARD_BREAKS = 4;
const EDGE_COLUMNS = 4;
const MAX_LINE_OR_COL = 10_000_000;
const UNQUOTED_LINE_SUFFIX = /^(.+?):([1-9]\d*)(?::([1-9]\d*))?(?::)?(?=\s|$)/u;
const QUOTED_LINE_SUFFIX = /^(.+?):([1-9]\d*)(?::([1-9]\d*))?$/u;

type FileRow = NonNullable<ReturnType<NonNullable<TerminalModel["fileRow"]>>>;
interface PathColumn extends CellPoint {
  readonly width: number;
  readonly directoryUri: string | undefined;
}

interface PathText {
  readonly text: string;
  readonly points: readonly PathColumn[];
}

function logicalRows(terminal: TerminalModel, row: number) {
  const metadata = terminal.fileRow?.(row);
  if (!metadata) return terminal.fileRow ? [] : [{ row, metadata }];
  const before: { row: number; metadata: FileRow }[] = [];
  const after: { row: number; metadata: FileRow }[] = [];
  let columns = metadata.columns;
  for (let previous = row - 1; previous >= 0; previous--) {
    const data = terminal.fileRow?.(previous);
    if (!data) return [];
    if (!data.wrapped) break;
    columns += data.columns;
    if (columns > MAX_COLUMNS) return [];
    before.push({ row: previous, metadata: data });
  }
  let data = metadata;
  for (let next = row + 1; data.wrapped; next++) {
    const following = terminal.fileRow?.(next);
    if (!following) return [];
    columns += following.columns;
    if (columns > MAX_COLUMNS) return [];
    after.push({ row: next, metadata: following });
    data = following;
  }
  return [...before.toReversed(), { row, metadata }, ...after];
}

function logicalText(terminal: TerminalModel, row: number) {
  let text = "";
  const points: PathColumn[] = [];
  const rows = logicalRows(terminal, row);
  const first = rows[0];
  const last = rows.at(-1);
  if (!first || !last) return;
  for (const part of rows) {
    if (part.metadata?.truncated) return;
    const cells = lineAt(terminal, part.row);
    if (!cells) return;
    const columns = part.metadata?.columns ?? cells.length;
    const directories = part.metadata?.directories ?? [];
    let span = 0;
    for (let col = 0; col < columns; col++) {
      const cell = cells[col];
      if (!cell) return;
      const value = cellText(terminal, part.row, col, cell);
      if (!value) continue;
      while ((directories[span]?.xEnd ?? Infinity) < col) span++;
      const mark = directories[span];
      const directoryUri = mark && mark.x <= col ? mark.uri : undefined;
      const point = { row: part.row, col, width: cell.width, directoryUri };
      text += value;
      for (let index = 0; index < value.length; index++) points.push(point);
    }
  }
  const end = text.trimEnd().length;
  const endCell = points[end - 1];
  const reachesEdge =
    last.metadata !== undefined &&
    endCell?.row === last.row &&
    endCell.col + endCell.width + EDGE_COLUMNS >= last.metadata.columns;
  return { text, points, firstRow: first.row, lastRow: last.row, reachesEdge };
}

function quotedEnd(text: string, start: number, quote: string): number {
  for (let end = start; end < text.length; end++) {
    if (text[end] === quote) return end;
    if (quote !== "'" && text[end] === "\\") end++;
  }
  return text.length;
}

function pathEnd(text: string, start: number): number {
  const opener = text[start - 1] ?? "";
  const closer = CLOSERS[opener];
  if (closer) {
    let depth = 1;
    for (let end = start; end < text.length; end++) {
      if (text[end] === opener) depth++;
      if (text[end] === closer && --depth === 0) return end;
    }
  }
  const tail = text.slice(start);
  const boundary = tail.search(PATH_BREAK);
  return start + (boundary < 0 ? tail : tail.slice(0, boundary)).trimEnd().length;
}

interface ParsedPathToken {
  readonly start: number;
  readonly end: number;
  readonly value: string;
  readonly rawValue?: string;
  readonly line?: number;
  readonly column?: number;
}

function parseLineNumber(raw: string | undefined): number | undefined {
  if (!raw) return undefined;
  const parsed = Number.parseInt(raw, 10);
  return Number.isSafeInteger(parsed) && parsed >= 1 && parsed <= MAX_LINE_OR_COL
    ? parsed
    : undefined;
}

function makeParsedPathToken(start: number, raw: string, quoted: boolean): ParsedPathToken {
  const match = (quoted ? QUOTED_LINE_SUFFIX : UNQUOTED_LINE_SUFFIX).exec(raw);
  const pathPart = match?.[1];
  const linePart = match?.[2];
  const colPart = match?.[3];
  if (!pathPart || pathPart.endsWith("/") || !linePart) {
    return { start, end: start + raw.length, value: raw };
  }
  const line = parseLineNumber(linePart);
  if (line === undefined) return { start, end: start + raw.length, value: raw };
  const column = colPart ? parseLineNumber(colPart) : undefined;
  if (colPart && column === undefined) return { start, end: start + raw.length, value: raw };
  const spanLength = pathPart.length + 1 + linePart.length + (colPart ? 1 + colPart.length : 0);
  const rawValue = raw.slice(0, spanLength);
  return {
    start,
    end: start + spanLength,
    value: pathPart,
    rawValue,
    line,
    ...(column !== undefined && { column }),
  };
}

function* filePaths(text: string): Generator<ParsedPathToken> {
  const fields = new RegExp(FIELD_START);
  for (let match = fields.exec(text); match; match = fields.exec(text)) {
    const [, quote, uri, prefix] = match;
    if (uri) continue;
    if (quote) {
      const start = fields.lastIndex;
      const end = quotedEnd(text, start, quote);
      fields.lastIndex = end + 1;
      const raw = text.slice(start, end);
      if (end < text.length && PATH_PREFIX.test(raw) && !raw.includes("\\")) {
        yield makeParsedPathToken(start, raw, true);
      }
      continue;
    }
    if (!prefix) continue;
    const start = fields.lastIndex - prefix.length;
    const raw = text.slice(start, pathEnd(text, start));
    const token = makeParsedPathToken(start, raw, false);
    fields.lastIndex = token.end;
    yield token;
  }
}

function fileTarget(
  value: string,
  cells: readonly PathColumn[],
): TerminalFileLink["target"] | undefined {
  if (value.startsWith("/") || value.startsWith("~/")) return { kind: "path", value };
  const directoryUri = cells[0]?.directoryUri;
  return directoryUri && cells.every((cell) => cell.directoryUri === directoryUri)
    ? { kind: "relative", value, directoryUri }
    : undefined;
}

function pathInText(
  line: PathText,
  point: CellPoint,
  firstBreak = Infinity,
  lastBreak = -Infinity,
): TerminalFileLink | null {
  const { text, points } = line;
  for (const { start, end, value, rawValue, line: targetLine, column } of filePaths(text)) {
    if (start >= firstBreak || end <= lastBreak) continue;
    const cells = points.slice(start, end);
    const hit = cells.filter((cell) => cell.row === point.row);
    const first = hit[0];
    const last = hit.at(-1);
    if (!first || !last || point.col < first.col || point.col >= last.col + last.width) continue;
    const target = fileTarget(value, cells);
    return target
      ? {
          target,
          ...(rawValue !== undefined && { rawValue }),
          ...(targetLine !== undefined && { line: targetLine }),
          ...(column !== undefined && { column }),
          row: point.row,
          startCol: first.col,
          endCol: last.col + last.width - 1,
        }
      : null;
  }
  return null;
}

type LogicalText = NonNullable<ReturnType<typeof logicalText>>;

function joinLines(lines: readonly LogicalText[], point: CellPoint): TerminalFileLink | null {
  let text = "";
  const points: PathColumn[] = [];
  let firstBreak = 0;
  let lastBreak = 0;
  for (const [index, line] of lines.entries()) {
    const start = index === 0 ? 0 : line.text.length - line.text.trimStart().length;
    const end = line.text.trimEnd().length;
    if (end <= start || text.length + end - start > MAX_COLUMNS) return null;
    if (index === 1) firstBreak = text.length;
    if (index > 0) lastBreak = text.length;
    text += line.text.slice(start, end);
    points.push(...line.points.slice(start, end));
  }
  return pathInText({ text, points }, point, firstBreak, lastBreak);
}

export function filePathsAt(terminal: TerminalModel, point: CellPoint): TerminalFileLink[] {
  const line = logicalText(terminal, point.row);
  if (!line) return [];
  const direct = pathInText(line, point);
  const paths = direct ? [direct] : [];
  if (!terminal.fileRow) return paths;

  // TUIs can insert their own line breaks and continuation indentation. Only
  // consider joins near the right edge. The host verifies each candidate.
  const above: LogicalText[] = [];
  for (let row = line.firstRow - 1; row >= 0 && above.length < MAX_HARD_BREAKS;) {
    const previous = logicalText(terminal, row);
    if (!previous?.reachesEdge) break;
    above.push(previous);
    row = previous.firstRow - 1;
  }
  const below: LogicalText[] = [];
  let current = line;
  while (current.reachesEdge && below.length < MAX_HARD_BREAKS) {
    const next = logicalText(terminal, current.lastRow + 1);
    if (!next?.text.trim()) break;
    below.push(next);
    current = next;
  }
  for (let breaks = 1; breaks <= Math.min(MAX_HARD_BREAKS, above.length + below.length); breaks++) {
    for (let up = Math.max(0, breaks - below.length); up <= Math.min(breaks, above.length); up++) {
      const candidate = joinLines(
        [...above.slice(0, up).toReversed(), line, ...below.slice(0, breaks - up)],
        point,
      );
      if (candidate) paths.push(candidate);
    }
  }
  return paths;
}

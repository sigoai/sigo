import type { SyntaxTokenRole } from "./theme.ts";

/** Line wrapping rule (Decision 0081): Markdown preview wraps naturally; code and diffs scroll horizontally. */
export type CodeWrapMode = "nowrap" | "wrap";

export type CodeDocumentKind = "code" | "diff" | "markdown-preview" | "markdown-source";

export interface SyntaxToken {
  readonly text: string;
  readonly role: SyntaxTokenRole;
  readonly italic?: boolean | undefined;
  readonly bold?: boolean | undefined;
  readonly underline?: boolean | undefined;
}

export type TokenizedLine = readonly SyntaxToken[];

/** Inclusive 1-based line range shared by selection ranges and agent just-written ranges. */
export interface LineRange {
  readonly start: number;
  readonly end: number;
}

export type DiffLineKind = "context" | "add" | "remove" | "hunk";

/** Structured line entry inside a server-parsed diff hunk (ADR-0039, Stage 5 SIGO-428). */
export interface DiffHunkLine {
  readonly kind: Exclude<DiffLineKind, "hunk">;
  readonly oldLine: number | null;
  readonly newLine: number | null;
  readonly text: string;
}

/** Structured diff hunk parsed on the server from `git diff` output. */
export interface DiffHunk {
  readonly header: string;
  readonly oldStart: number;
  readonly oldLines: number;
  readonly newStart: number;
  readonly newLines: number;
  readonly lines: readonly DiffHunkLine[];
}

/** Unified virtualized line row rendered by Web, Desktop, and Mobile viewers. */
export interface CodeLineRow {
  readonly index: number;
  readonly lineNumber: number | null;
  readonly oldLineNumber?: number | null | undefined;
  readonly sign: "" | "+" | "-";
  readonly kind: "code" | DiffLineKind;
  readonly text: string;
  readonly tokens: TokenizedLine;
  readonly selected: boolean;
  readonly justWritten: boolean;
  readonly target: boolean;
  /** Offsets in `text` of the words that differ from the line it replaces. */
  readonly changed?: readonly [start: number, end: number] | undefined;
}

/** Half-open 0-based row window `[startIndex, endIndex)` for virtualized rendering. */
export interface LineWindow {
  readonly startIndex: number;
  readonly endIndex: number;
  readonly totalLines: number;
}

export interface BuildCodeLineRowsOptions {
  readonly lines: readonly string[];
  readonly tokensByLine?: readonly TokenizedLine[] | null | undefined;
  readonly selectedRange?: LineRange | null | undefined;
  readonly justWrittenRanges?: readonly LineRange[] | undefined;
  readonly targetLine?: number | null | undefined;
}

export interface BuildDiffLineRowsOptions {
  readonly hunks: readonly DiffHunk[];
  readonly newTokensByLineNumber?: ReadonlyMap<number, TokenizedLine> | null | undefined;
  readonly oldTokensByLineNumber?: ReadonlyMap<number, TokenizedLine> | null | undefined;
  readonly selectedRange?: LineRange | null | undefined;
  readonly justWrittenRanges?: readonly LineRange[] | undefined;
  readonly targetLine?: number | null | undefined;
}

export interface DiffTokenizationInputs {
  /** Joined context + add lines ready for syntax tokenization. */
  readonly newCode: string;
  /** 1-based new-file line number corresponding to each line of `newCode`. */
  readonly newLineNumbers: readonly number[];
  /** Joined context + remove lines ready for syntax tokenization. */
  readonly oldCode: string;
  /** 1-based old-file line number corresponding to each line of `oldCode`. */
  readonly oldLineNumbers: readonly number[];
}

export interface FormattedDiffCounts {
  readonly added: string;
  readonly removed: string;
  readonly ariaLabel: string;
}

/** Split UTF-8 text into display lines, normalizing CRLF and dropping a single trailing newline. */
export function splitCodeLines(text: string): readonly string[] {
  if (text.length === 0) return [];
  const normalized = text.replace(/\r\n/g, "\n");
  const trimmed = normalized.endsWith("\n") ? normalized.slice(0, -1) : normalized;
  return trimmed.split("\n");
}

/** Resolve wrapping rule per document kind: Markdown preview wraps, code/diff/source scroll horizontally. */
export function resolveWrapMode(kind: CodeDocumentKind): CodeWrapMode {
  return kind === "markdown-preview" ? "wrap" : "nowrap";
}

/** Compute a clamped virtualized row window `[startIndex, endIndex)` with symmetric overscan. */
export function computeLineWindow(
  totalLines: number,
  visibleStart: number,
  visibleCount: number,
  overscan = 16,
): LineWindow {
  if (totalLines <= 0) {
    return { startIndex: 0, endIndex: 0, totalLines: 0 };
  }
  const safeOverscan = Math.max(0, Math.floor(overscan));
  const safeVisibleStart = Math.max(0, Math.floor(visibleStart));
  const safeVisibleCount = Math.max(0, Math.floor(visibleCount));
  const startIndex = Math.max(0, Math.min(totalLines, safeVisibleStart - safeOverscan));
  const endIndex = Math.max(
    startIndex,
    Math.min(totalLines, safeVisibleStart + safeVisibleCount + safeOverscan),
  );
  return { startIndex, endIndex, totalLines };
}

/** Slice any row array using a computed `LineWindow`. */
export function sliceLineWindow<T>(rows: readonly T[], window: LineWindow): readonly T[] {
  return rows.slice(window.startIndex, window.endIndex);
}

/** Normalize an anchor/focus 1-based line pair into an ascending inclusive `LineRange`. */
export function normalizeLineSelection(anchor: number, focus: number, maxLine?: number): LineRange {
  const clamp = (line: number): number => {
    const floored = Math.max(1, Math.floor(line));
    return maxLine !== undefined ? Math.min(Math.max(1, Math.floor(maxLine)), floored) : floored;
  };
  const a = clamp(anchor);
  const b = clamp(focus);
  return a <= b ? { start: a, end: b } : { start: b, end: a };
}

/** Check whether a 1-based line number falls within an inclusive `LineRange`. */
export function isLineInRange(lineNumber: number, range: LineRange | null | undefined): boolean {
  if (!range || lineNumber < 1) return false;
  return lineNumber >= range.start && lineNumber <= range.end;
}

/** Merge unsorted, overlapping, or adjacent 1-based line ranges into sorted disjoint ranges. */
export function mergeLineRanges(ranges: readonly LineRange[]): readonly LineRange[] {
  if (ranges.length === 0) return [];
  const sorted = ranges
    .map((range) => normalizeLineSelection(range.start, range.end))
    .sort((a, b) => a.start - b.start || a.end - b.end);

  const merged: LineRange[] = [];
  for (const current of sorted) {
    const prev = merged[merged.length - 1];
    if (!prev || current.start > prev.end + 1) {
      merged.push(current);
    } else if (current.end > prev.end) {
      merged[merged.length - 1] = { start: prev.start, end: current.end };
    }
  }
  return merged;
}

/** Check whether a 1-based line number falls within any range in a list. */
export function isLineInRanges(
  lineNumber: number,
  ranges: readonly LineRange[] | undefined,
): boolean {
  if (!ranges || ranges.length === 0 || lineNumber < 1) return false;
  for (const range of ranges) {
    if (lineNumber >= range.start && lineNumber <= range.end) return true;
  }
  return false;
}

/** Format a file selection reference (`<relativePath>:<from>-<to>` or `<relativePath>:<line>`). */
export function formatSelectionReference(relativePath: string, range: LineRange): string {
  const normalized = normalizeLineSelection(range.start, range.end);
  return normalized.start === normalized.end
    ? `${relativePath}:${normalized.start}`
    : `${relativePath}:${normalized.start}-${normalized.end}`;
}

/** Extract the plain text covered by an inclusive 1-based `LineRange`. */
export function extractSelectedLinesText(lines: readonly string[], range: LineRange): string {
  if (lines.length === 0) return "";
  const normalized = normalizeLineSelection(range.start, range.end, lines.length);
  return lines.slice(normalized.start - 1, normalized.end).join("\n");
}

function plainTokensForLine(text: string): TokenizedLine {
  return [{ text, role: "plain" }];
}

/** Build unified virtualized rows for a code or Markdown-source file. */
export function buildCodeLineRows(options: BuildCodeLineRowsOptions): readonly CodeLineRow[] {
  const { lines, tokensByLine, selectedRange, justWrittenRanges, targetLine } = options;
  const normalizedJustWritten = justWrittenRanges ? mergeLineRanges(justWrittenRanges) : undefined;

  return lines.map((text, index): CodeLineRow => {
    const lineNumber = index + 1;
    const tokens = tokensByLine?.[index] ?? plainTokensForLine(text);
    return {
      index,
      lineNumber,
      sign: "",
      kind: "code",
      text,
      tokens,
      selected: isLineInRange(lineNumber, selectedRange),
      justWritten: isLineInRanges(lineNumber, normalizedJustWritten),
      target: targetLine === lineNumber,
    };
  });
}

/** Below this part of the shorter line in common, two lines are another text, not an edit. */
const SAME_LINE = 0.6;

type ChangedWords = readonly [start: number, end: number];

/** What differs between a removed line and the added line right under it; undefined for unlike lines. */
export function changedWords(
  before: string,
  after: string,
): { readonly before: ChangedWords; readonly after: ChangedWords } | undefined {
  const shorter = Math.min(before.length, after.length);
  let start = 0;
  while (start < shorter && before[start] === after[start]) start += 1;
  let end = 0;
  while (
    end < shorter - start &&
    before[before.length - 1 - end] === after[after.length - 1 - end]
  ) {
    end += 1;
  }
  if (shorter === 0 || start + end < shorter * SAME_LINE) return undefined;
  return { before: [start, before.length - end], after: [start, after.length - end] };
}

const unchangedLines = (count: number): string =>
  `${count.toLocaleString("en-US")} unchanged ${count === 1 ? "line" : "lines"}`;

/**
 * Build unified virtualized rows for a server-parsed unified diff (`DiffHunk[]`). What a patch leaves
 * out is one `hunk` row with the number of its lines (DiffLines board).
 */
export function buildDiffLineRows(options: BuildDiffLineRowsOptions): readonly CodeLineRow[] {
  const {
    hunks,
    newTokensByLineNumber,
    oldTokensByLineNumber,
    selectedRange,
    justWrittenRanges,
    targetLine,
  } = options;
  const normalizedJustWritten = justWrittenRanges ? mergeLineRanges(justWrittenRanges) : undefined;
  const rows: CodeLineRow[] = [];

  let next = 1;
  for (const hunk of hunks) {
    // Without new lines the header names the line before the hunk.
    const first = hunk.newLines === 0 ? hunk.newStart + 1 : hunk.newStart;
    const hidden = first - next;
    next = first + hunk.newLines;
    if (hidden > 0) {
      const text = unchangedLines(hidden);
      rows.push({
        index: rows.length,
        lineNumber: null,
        oldLineNumber: null,
        sign: "",
        kind: "hunk",
        text,
        tokens: plainTokensForLine(text),
        selected: false,
        justWritten: false,
        target: false,
      });
    }

    for (const [at, entry] of hunk.lines.entries()) {
      const before = hunk.lines[at - 1];
      const after = hunk.lines[at + 1];
      const changed =
        entry.kind === "remove" && after?.kind === "add"
          ? changedWords(entry.text, after.text)?.before
          : entry.kind === "add" && before?.kind === "remove"
            ? changedWords(before.text, entry.text)?.after
            : undefined;
      const sign: "" | "+" | "-" = entry.kind === "add" ? "+" : entry.kind === "remove" ? "-" : "";
      const lineNumber = entry.newLine;
      const tokens =
        entry.kind === "remove"
          ? ((entry.oldLine !== null ? oldTokensByLineNumber?.get(entry.oldLine) : undefined) ??
            plainTokensForLine(entry.text))
          : ((entry.newLine !== null ? newTokensByLineNumber?.get(entry.newLine) : undefined) ??
            plainTokensForLine(entry.text));

      rows.push({
        index: rows.length,
        lineNumber,
        oldLineNumber: entry.oldLine,
        sign,
        kind: entry.kind,
        text: entry.text,
        tokens,
        selected: lineNumber !== null && isLineInRange(lineNumber, selectedRange),
        justWritten: lineNumber !== null && isLineInRanges(lineNumber, normalizedJustWritten),
        target: lineNumber !== null && targetLine === lineNumber,
        ...(changed && { changed }),
      });
    }
  }

  return rows;
}

/**
 * Extract compact old/new code streams from structured server diff hunks so clients can
 * syntax-highlight both added/context lines and removed lines with the shared Shiki highlighter.
 */
export function extractDiffTokenizationInputs(hunks: readonly DiffHunk[]): DiffTokenizationInputs {
  const newLines: string[] = [];
  const newLineNumbers: number[] = [];
  const oldLines: string[] = [];
  const oldLineNumbers: number[] = [];

  for (const hunk of hunks) {
    for (const line of hunk.lines) {
      if (line.kind === "context") {
        if (line.newLine !== null) {
          newLines.push(line.text);
          newLineNumbers.push(line.newLine);
        }
        if (line.oldLine !== null) {
          oldLines.push(line.text);
          oldLineNumbers.push(line.oldLine);
        }
      } else if (line.kind === "add") {
        if (line.newLine !== null) {
          newLines.push(line.text);
          newLineNumbers.push(line.newLine);
        }
      } else if (line.oldLine !== null) {
        oldLines.push(line.text);
        oldLineNumbers.push(line.oldLine);
      }
    }
  }

  return {
    newCode: newLines.join("\n"),
    newLineNumbers,
    oldCode: oldLines.join("\n"),
    oldLineNumbers,
  };
}

/** Map 0-based `TokenizedLine[]` produced by a highlighter onto their corresponding 1-based line numbers. */
export function mapTokensToLineNumbers(
  lineNumbers: readonly number[],
  tokensByLine: readonly TokenizedLine[] | null | undefined,
): ReadonlyMap<number, TokenizedLine> {
  const mapped = new Map<number, TokenizedLine>();
  if (!tokensByLine || tokensByLine.length === 0 || lineNumbers.length === 0) {
    return mapped;
  }
  const limit = Math.min(lineNumbers.length, tokensByLine.length);
  for (let i = 0; i < limit; i += 1) {
    const lineNum = lineNumbers[i];
    const tokens = tokensByLine[i];
    if (lineNum !== undefined && tokens !== undefined) {
      mapped.set(lineNum, tokens);
    }
  }
  return mapped;
}

/** Map full-file 0-based `TokenizedLine[]` onto 1-based line numbers for `buildDiffLineRows`. */
export function mapFileTokensByLineNumber(
  tokensByLine: readonly TokenizedLine[] | null | undefined,
): ReadonlyMap<number, TokenizedLine> {
  const mapped = new Map<number, TokenizedLine>();
  if (!tokensByLine || tokensByLine.length === 0) return mapped;
  for (let i = 0; i < tokensByLine.length; i += 1) {
    const tokens = tokensByLine[i];
    if (tokens !== undefined) {
      mapped.set(i + 1, tokens);
    }
  }
  return mapped;
}

/** Count total added and removed lines across structured server diff hunks. */
export function summarizeDiffHunks(hunks: readonly DiffHunk[]): {
  readonly added: number;
  readonly removed: number;
} {
  let added = 0;
  let removed = 0;
  for (const hunk of hunks) {
    for (const line of hunk.lines) {
      if (line.kind === "add") added += 1;
      else if (line.kind === "remove") removed += 1;
    }
  }
  return { added, removed };
}

/** Format `+N` and `−M` (Unicode minus) labels and accessible summary matching FilePeek board copy. */
export function formatDiffCounts(added: number, removed: number): FormattedDiffCounts {
  const safeAdded = Math.max(0, Math.floor(added));
  const safeRemoved = Math.max(0, Math.floor(removed));
  const addedWord = safeAdded === 1 ? "line" : "lines";
  return {
    added: `+${safeAdded}`,
    removed: `\u2212${safeRemoved}`,
    ariaLabel: `${safeAdded} ${addedWord} added, ${safeRemoved} removed`,
  };
}

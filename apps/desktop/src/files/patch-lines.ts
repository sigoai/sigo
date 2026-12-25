import type { LineRange } from "./FileSelectionToolbar.tsx";

export interface PatchLine {
  /** Its number in the file, from 1. */
  readonly number: number;
  readonly text: string;
  /** Its row in a unified view, from 0. */
  readonly row: number;
}

export interface PatchLines {
  /** Unchanged lines hidden before each hunk. */
  readonly gaps: readonly number[];
  /** The lines of each side, in the order the patch shows them. */
  readonly old: readonly PatchLine[];
  readonly new: readonly PatchLine[];
  /** Rows of a unified view, hunk headers included. */
  readonly rows: number;
}

/** A part of a patch that is drawn on its own, itself a patch. */
export interface PatchPiece extends PatchLines {
  readonly patch: string;
  /** It goes on where the piece before it ends, without unchanged lines between them. */
  readonly continued: boolean;
}

/** Few enough lines to make within a frame or two, as each line is a dozen native views. */
const PIECE_ROWS = 14;
/** Removed lines and the ones in their place stay in one piece up to here. */
const MOST_ROWS = 40;

const HUNK = /^@@ -(\d+)(?:,(\d+))? \+(\d+)(?:,(\d+))? @@/u;

interface Hunk {
  /** Number of its first line on each side, from 1. */
  readonly old: number;
  readonly new: number;
  /** Its lines with their signs. */
  readonly lines: readonly string[];
}

const countOf = (lines: readonly string[], otherSide: "+" | "-") =>
  lines.filter((line) => line[0] !== otherSide && line[0] !== "\\").length;

function readHunks(patch: string): Hunk[] {
  const hunks: (Hunk & { readonly lines: string[] })[] = [];
  let oldLeft = 0;
  let newLeft = 0;
  for (const line of patch.split("\n")) {
    const current = hunks.at(-1);
    if (current && line.startsWith("\\")) {
      current.lines.push(line);
      continue;
    }
    // The counts say where a hunk ends, so a removed `-- a` is not taken for a file header.
    if (oldLeft === 0 && newLeft === 0) {
      const hunk = HUNK.exec(line);
      if (!hunk) continue;
      oldLeft = Number(hunk[2] ?? 1);
      newLeft = Number(hunk[4] ?? 1);
      // Without lines on a side the header names the line before the hunk.
      hunks.push({
        old: Number(hunk[1]) + (oldLeft === 0 ? 1 : 0),
        new: Number(hunk[3]) + (newLeft === 0 ? 1 : 0),
        lines: [],
      });
      continue;
    }
    current?.lines.push(line);
    if (line[0] !== "+") oldLeft -= 1;
    if (line[0] !== "-") newLeft -= 1;
  }
  return hunks;
}

/** `shownTo` is the old line that comes next after those of the hunks before these. */
function linesOf(hunks: readonly Hunk[], shownTo = 1): PatchLines {
  const gaps: number[] = [];
  const sides = { old: [] as PatchLine[], new: [] as PatchLine[] };
  let rows = 0;
  let oldNext = shownTo;
  for (const hunk of hunks) {
    gaps.push(Math.max(0, hunk.old - oldNext));
    oldNext = hunk.old;
    let newNext = hunk.new;
    rows += 1;
    for (const line of hunk.lines) {
      const sign = line[0];
      if (sign === "\\") continue;
      const text = line.slice(1);
      if (sign !== "+") {
        sides.old.push({ number: oldNext, text, row: rows });
        oldNext += 1;
      }
      if (sign !== "-") {
        sides.new.push({ number: newNext, text, row: rows });
        newNext += 1;
      }
      rows += 1;
    }
  }
  return { gaps, ...sides, rows };
}

/** Reads the unified diff of one file. */
export function readPatch(patch: string): PatchLines {
  return linesOf(readHunks(patch));
}

/** Where to cut `lines`: beside an unchanged line, so the words of a changed one keep their pair. */
function cutAt(lines: readonly string[]): number {
  const same = (at: number) => lines[at]?.[0] === " ";
  for (let at = PIECE_ROWS; at > PIECE_ROWS / 2; at -= 1) {
    if (same(at - 1) || same(at)) return at;
  }
  const end = lines.findIndex((_, at) => at > PIECE_ROWS && same(at));
  const block = lines.slice(PIECE_ROWS / 2, end < 0 ? lines.length : end);
  const signs = new Set(block.map((line) => line[0]));
  const at = PIECE_ROWS / 2 + block.length;
  if (signs.has("-") && signs.has("+") && at <= MOST_ROWS) return at;
  // `\ No newline at end of file` belongs to the line before it.
  return lines[PIECE_ROWS]?.[0] === "\\" ? PIECE_ROWS + 1 : PIECE_ROWS;
}

function cutHunk(hunk: Hunk): Hunk[] {
  const parts: Hunk[] = [];
  let rest = hunk;
  while (rest.lines.length > PIECE_ROWS + 1) {
    const at = cutAt(rest.lines);
    const lines = rest.lines.slice(0, at);
    parts.push({ ...rest, lines });
    rest = {
      old: rest.old + countOf(lines, "+"),
      new: rest.new + countOf(lines, "-"),
      lines: rest.lines.slice(at),
    };
  }
  return rest.lines.length > 0 ? [...parts, rest] : parts;
}

/** Without lines on a side the header names the line before the hunk. */
const rangeOf = (start: number, count: number) => `${count === 0 ? start - 1 : start},${count}`;

function writeHunk({ old, new: next, lines }: Hunk): string {
  const header = `@@ -${rangeOf(old, countOf(lines, "+"))} +${rangeOf(next, countOf(lines, "-"))} @@`;
  return `${[header, ...lines].join("\n")}\n`;
}

/**
 * Cuts the diff of one file into pieces of about `PIECE_ROWS` lines. A `DiffView` as tall as its
 * lines makes them all, so a list of pieces makes only those near the view.
 */
export function splitPatch(patch: string): readonly PatchPiece[] {
  const groups: { readonly hunks: Hunk[]; readonly continued: boolean }[] = [];
  let rows = 0;
  for (const hunk of readHunks(patch)) {
    for (const [part, cut] of cutHunk(hunk).entries()) {
      const group = groups.at(-1);
      rows += cut.lines.length + 1;
      if (group && part === 0 && rows <= PIECE_ROWS) {
        group.hunks.push(cut);
      } else {
        groups.push({ hunks: [cut], continued: part > 0 });
        rows = cut.lines.length + 1;
      }
    }
  }
  let shownTo = 1;
  return groups.map(({ hunks, continued }) => {
    const { gaps, old, new: next, rows: tall } = linesOf(hunks, shownTo);
    const last = hunks.at(-1);
    if (last) shownTo = last.old + countOf(last.lines, "+");
    const text = `--- a\n+++ b\n${hunks.map(writeHunk).join("")}`;
    return { patch: text, continued, gaps, old, new: next, rows: tall };
  });
}

export interface PatchSelection {
  readonly range: LineRange;
  readonly text: string;
}

/** `start` and `end` count the lines one side of the patch shows, from 0. */
export function patchSelection(
  patch: PatchLines,
  picked: { readonly side: "old" | "new"; readonly start: number; readonly end: number },
): PatchSelection | null {
  const lines = patch[picked.side].slice(picked.start, picked.end + 1);
  const first = lines[0];
  const last = lines.at(-1);
  if (!first || !last) return null;
  return {
    range: { start: first.number, end: last.number },
    text: lines.map((line) => line.text).join("\n"),
  };
}

/** Lines of one side of a file, by their numbers in it. */
export interface LinePick extends LineRange {
  readonly side: "old" | "new";
}

/** The part of `pick` that `piece` shows, counted as `patchSelection` does. */
export function pickedIn(piece: PatchLines, pick: LinePick) {
  const lines = piece[pick.side];
  const start = lines.findIndex((line) => line.number >= pick.start);
  const end = lines.findLastIndex((line) => line.number <= pick.end);
  return start < 0 || end < start ? null : { side: pick.side, start, end };
}

/** Number of the line `piece` shows at `row` on `side`, or of the last one above. */
export function lineAt(piece: PatchLines, side: "old" | "new", row: number): number | undefined {
  const lines = piece[side];
  return (lines.findLast((line) => line.row <= row) ?? lines[0])?.number;
}

/** What a file shows of `pick`, over all its pieces. */
export function pickedText(pieces: readonly PatchPiece[], pick: LinePick): PatchSelection {
  const lines = pieces
    .flatMap((piece) => piece[pick.side])
    .filter(({ number }) => number >= pick.start && number <= pick.end);
  return {
    range: { start: pick.start, end: pick.end },
    text: lines.map((line) => line.text).join("\n"),
  };
}

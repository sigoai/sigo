import type { LineRange } from "./FileSelectionToolbar.tsx";

export interface PatchLine {
  /** Its number in the file, from 1. */
  readonly number: number;
  readonly text: string;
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

const HUNK = /^@@ -(\d+)(?:,(\d+))? \+(\d+)(?:,(\d+))? @@/u;

/** Reads the unified diff of one file. */
export function readPatch(patch: string): PatchLines {
  const gaps: number[] = [];
  const sides = { old: [] as PatchLine[], new: [] as PatchLine[] };
  let rows = 0;
  let oldNext = 1;
  let oldLeft = 0;
  let newNext = 1;
  let newLeft = 0;
  for (const line of patch.split("\n")) {
    // The counts say where a hunk ends, so a removed `-- a` is not taken for a file header.
    if (oldLeft === 0 && newLeft === 0) {
      const hunk = HUNK.exec(line);
      if (!hunk) continue;
      const oldStart = Number(hunk[1]);
      oldLeft = Number(hunk[2] ?? 1);
      newLeft = Number(hunk[4] ?? 1);
      // Without old lines the header names the line before the hunk.
      const first = oldLeft === 0 ? oldStart + 1 : oldStart;
      gaps.push(Math.max(0, first - oldNext));
      oldNext = first;
      newNext = newLeft === 0 ? Number(hunk[3]) + 1 : Number(hunk[3]);
      rows += 1;
      continue;
    }
    const sign = line.charAt(0);
    if (sign === "\\") continue;
    const text = line.slice(1);
    if (sign !== "+") {
      sides.old.push({ number: oldNext, text });
      oldNext += 1;
      oldLeft -= 1;
    }
    if (sign !== "-") {
      sides.new.push({ number: newNext, text });
      newNext += 1;
      newLeft -= 1;
    }
    rows += 1;
  }
  return { gaps, ...sides, rows };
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

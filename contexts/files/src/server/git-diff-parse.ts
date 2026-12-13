import type { FilesDiffHunk, FilesDiffHunkLine } from "../contract.ts";

// Strict server-side unified diff parsing (ADR-0038, ADR-0039, SIGO-428).

const HUNK_HEADER_RE = /^@@ -(\d+)(?:,(\d+))? \+(\d+)(?:,(\d+))? @@(.*)$/;

export interface ParsedUnifiedDiff {
  readonly hunks: readonly FilesDiffHunk[];
  readonly added: number;
  readonly removed: number;
  readonly binary: boolean;
  readonly detectedStatus?: "added" | "deleted" | undefined;
}

export interface SynthesizedUntrackedDiff {
  readonly hunks: readonly FilesDiffHunk[];
  readonly added: number;
  readonly removed: number;
}

function stripTrailingCr(line: string): string {
  return line.endsWith("\r") ? line.slice(0, -1) : line;
}

/**
 * Parse raw unified diff output from `git diff --no-ext-diff --no-textconv --no-color -U3`
 * into structured `FilesDiffHunk[]` with 1-based old/new line numbers and exact add/remove counts.
 */
export function parseUnifiedDiff(stdout: string): ParsedUnifiedDiff {
  if (stdout.length === 0) {
    return { hunks: [], added: 0, removed: 0, binary: false };
  }

  const normalized = stdout.endsWith("\n") ? stdout.slice(0, -1) : stdout;
  const rawLines = normalized.split("\n");

  const hunks: FilesDiffHunk[] = [];
  let totalAdded = 0;
  let totalRemoved = 0;
  let detectedStatus: "added" | "deleted" | undefined;

  let currentHeader: string | null = null;
  let currentOldStart = 0;
  let currentOldLines = 0;
  let currentNewStart = 0;
  let currentNewLines = 0;
  let currentLines: FilesDiffHunkLine[] = [];
  let oldCursor = 0;
  let newCursor = 0;
  let oldRemaining = 0;
  let newRemaining = 0;

  const flushHunk = (): void => {
    if (currentHeader === null) return;
    hunks.push({
      header: currentHeader,
      oldStart: currentOldStart,
      oldLines: currentOldLines,
      newStart: currentNewStart,
      newLines: currentNewLines,
      lines: currentLines,
    });
    currentHeader = null;
    currentLines = [];
  };

  for (const rawLine of rawLines) {
    const line = stripTrailingCr(rawLine);

    if (currentHeader === null || (oldRemaining <= 0 && newRemaining <= 0)) {
      if (line.startsWith("Binary files ") && line.endsWith(" differ")) {
        return { hunks: [], added: 0, removed: 0, binary: true };
      }
      if (line === "GIT binary patch") {
        return { hunks: [], added: 0, removed: 0, binary: true };
      }
      if (line.startsWith("new file mode ")) {
        detectedStatus = "added";
        continue;
      }
      if (line.startsWith("deleted file mode ")) {
        detectedStatus = "deleted";
        continue;
      }
    }

    const match = HUNK_HEADER_RE.exec(line);
    if (match) {
      flushHunk();
      currentHeader = line;
      currentOldStart = Number.parseInt(match[1] ?? "0", 10);
      currentOldLines = match[2] !== undefined ? Number.parseInt(match[2], 10) : 1;
      currentNewStart = Number.parseInt(match[3] ?? "0", 10);
      currentNewLines = match[4] !== undefined ? Number.parseInt(match[4], 10) : 1;
      currentLines = [];
      oldCursor = currentOldStart;
      newCursor = currentNewStart;
      oldRemaining = currentOldLines;
      newRemaining = currentNewLines;
      continue;
    }

    if (currentHeader === null) {
      continue;
    }

    if (line.startsWith("\\")) {
      // `\ No newline at end of file` metadata marker; skip without advancing line cursors.
      continue;
    }

    if (oldRemaining <= 0 && newRemaining <= 0) {
      flushHunk();
      continue;
    }

    const prefix = line[0];
    if (prefix === "+" && newRemaining > 0) {
      currentLines.push({
        kind: "add",
        oldLine: null,
        newLine: newCursor,
        text: line.slice(1),
      });
      newCursor += 1;
      newRemaining -= 1;
      totalAdded += 1;
    } else if (prefix === "-" && oldRemaining > 0) {
      currentLines.push({
        kind: "remove",
        oldLine: oldCursor,
        newLine: null,
        text: line.slice(1),
      });
      oldCursor += 1;
      oldRemaining -= 1;
      totalRemoved += 1;
    } else if ((prefix === " " || line === "") && oldRemaining > 0 && newRemaining > 0) {
      currentLines.push({
        kind: "context",
        oldLine: oldCursor,
        newLine: newCursor,
        text: prefix === " " ? line.slice(1) : "",
      });
      oldCursor += 1;
      newCursor += 1;
      oldRemaining -= 1;
      newRemaining -= 1;
    } else {
      flushHunk();
    }
  }

  flushHunk();
  return {
    hunks,
    added: totalAdded,
    removed: totalRemoved,
    binary: false,
    ...(detectedStatus !== undefined ? { detectedStatus } : {}),
  };
}

/** Split text into display lines and synthesize one all-added diff hunk for an untracked file. */
export function synthesizeUntrackedDiff(text: string): SynthesizedUntrackedDiff {
  if (text.length === 0) {
    return { hunks: [], added: 0, removed: 0 };
  }
  const normalized = text.replace(/\r\n/g, "\n");
  const trimmed = normalized.endsWith("\n") ? normalized.slice(0, -1) : normalized;
  const lines = trimmed.split("\n");
  if (lines.length === 0) {
    return { hunks: [], added: 0, removed: 0 };
  }

  const hunkLines: FilesDiffHunkLine[] = lines.map((lineText, index) => ({
    kind: "add",
    oldLine: null,
    newLine: index + 1,
    text: lineText,
  }));

  return {
    added: hunkLines.length,
    removed: 0,
    hunks: [
      {
        header: `@@ -0,0 +1,${hunkLines.length} @@`,
        oldStart: 0,
        oldLines: 0,
        newStart: 1,
        newLines: hunkLines.length,
        lines: hunkLines,
      },
    ],
  };
}

// Turns the changes that Sigo captured, and the patches read so far, into the diff of a Review.
import {
  missingChanges,
  type CapturedChanges,
  type ChangedFile,
  type DeliveryChange,
} from "./delivery-evidence.ts";
import type {
  ReviewDiffHunk,
  ReviewDiffLine,
  ReviewDiffView,
  ReviewFileView,
} from "./review-view.ts";

/** A longer file waits for a press, so that it does not push the others away. */
const LONG_FILE_LINES = 500;
/** What is read without a press. Every file is one read, over the relay on a phone. */
const EAGER_FILES = 40;
const EAGER_LINES = 3000;
/** The most changed lines that one file shows. */
const SHOWN_LINES = 4000;

const PICTURE = /\.(?:avif|bmp|gif|heic|icns|ico|jpe?g|png|tiff?|webp)$/iu;

const changedLines = ({ lines }: ChangedFile) => (lines ? lines.added + lines.removed : 0);

/** The files whose lines are read as soon as the diff opens. */
export function eagerDiffPaths({ files }: CapturedChanges): ReadonlySet<string> {
  const paths = new Set<string>();
  let total = 0;
  for (const file of files) {
    const count = changedLines(file);
    if (count === 0 || count > LONG_FILE_LINES) continue;
    if (paths.size === EAGER_FILES || total + count > EAGER_LINES) break;
    paths.add(file.path);
    total += count;
  }
  return paths;
}

export type FilePatch =
  | { readonly state: "reading" }
  | { readonly state: "failed" }
  | { readonly state: "read"; readonly change: DeliveryChange };

/** `patches` holds the files that were asked for. */
export function reviewDiffView(
  changes: CapturedChanges,
  patches: ReadonlyMap<string, FilePatch>,
): ReviewDiffView {
  const eager = eagerDiffPaths(changes);
  const [first, ...rest] = changes.files.map((file) =>
    fileView(file, patches.get(file.path), eager.has(file.path)),
  );
  if (!first) return { state: "failed", reason: "The computer sent no list of files." };
  const missing = missingChanges(changes);
  return {
    state: "ready",
    added: changes.addedLines,
    removed: changes.removedLines,
    fileCount: changes.totalFiles,
    files: [first, ...rest],
    ...(missing.length > 0 && { missing }),
  };
}

const NO_PATCH = {
  not_text: "Not a text file. Its lines cannot be shown.",
  too_long: "This change is too long to show. Open the file on the computer.",
  gone: "This change is no longer on the computer.",
} as const;

function fileView(file: ChangedFile, patch: FilePatch | undefined, eager: boolean): ReviewFileView {
  const { path, previousPath, lines } = file;
  if (!lines) return { path, kind: PICTURE.test(path) ? "picture" : "binary" };
  if (changedLines(file) === 0)
    return {
      path,
      kind: "unread",
      reason:
        previousPath === undefined
          ? "No lines were changed."
          : `Renamed from ${previousPath}. No lines were changed.`,
    };
  if (patch?.state === "read") {
    if ("noPatch" in patch.change)
      return { path, kind: "unread", reason: NO_PATCH[patch.change.noPatch] };
    const { hunks, cutLines } = cutHunks(parsePatch(patch.change.patch));
    return { path, kind: "lines", ...lines, hunks, cutLines };
  }
  return {
    path,
    kind: patch?.state === "failed" ? "failed" : isLong(file) ? "long" : "later",
    ...lines,
    reading: patch?.state === "reading" || (patch === undefined && eager),
  };
}

const isLong = (file: ChangedFile) => changedLines(file) > LONG_FILE_LINES;

const HUNK = /^@@ -(\d+)(?:,(\d+))? \+(\d+)(?:,(\d+))? @@/u;

/**
 * The hunks of a unified diff of one file. The counts in a header say how many lines follow, so a changed
 * line that looks like a header of a file or a hunk stays a line.
 */
export function parsePatch(patch: string): readonly ReviewDiffHunk[] {
  const source = patch.split("\n");
  const hunks: ReviewDiffHunk[] = [];
  let at = 0;
  while (at < source.length) {
    const header = source[at++] ?? "";
    const match = HUNK.exec(header);
    if (!match) continue;
    const oldStart = Number(match[1]);
    const oldLines = Number(match[2] ?? 1);
    const newStart = Number(match[3]);
    const newLines = Number(match[4] ?? 1);
    const lines: ReviewDiffLine[] = [];
    let oldLine = oldStart;
    let newLine = newStart;
    while (at < source.length && (oldLine < oldStart + oldLines || newLine < newStart + newLines)) {
      const line = source[at++] ?? "";
      const text = line.slice(1).replace(/\r$/u, "");
      if (line.startsWith("+"))
        lines.push({ kind: "add", oldLine: null, newLine: newLine++, text });
      else if (line.startsWith("-"))
        lines.push({ kind: "remove", oldLine: oldLine++, newLine: null, text });
      else if (!line.startsWith("\\"))
        lines.push({ kind: "context", oldLine: oldLine++, newLine: newLine++, text });
    }
    hunks.push({ header, oldStart, oldLines, newStart, newLines, lines });
  }
  return hunks;
}

function cutHunks(hunks: readonly ReviewDiffHunk[]): {
  readonly hunks: readonly ReviewDiffHunk[];
  readonly cutLines: number;
} {
  const shown: ReviewDiffHunk[] = [];
  let room = SHOWN_LINES;
  let cutLines = 0;
  for (const hunk of hunks) {
    const lines = hunk.lines.slice(0, room);
    room -= lines.length;
    cutLines += hunk.lines.slice(lines.length).filter(({ kind }) => kind !== "context").length;
    if (lines.length > 0) shown.push({ ...hunk, lines });
  }
  return { hunks: shown, cutLines };
}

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
/** The most lines that one file shows before a press. */
const SHOWN_LINES = 4000;

const PICTURE = /\.(?:avif|bmp|gif|heic|icns|ico|jpe?g|png|tiff?|webp)$/iu;

const changedLines = ({ lines }: ChangedFile) => (lines ? lines.added + lines.removed : 0);

/** The files whose lines are read as soon as the diff opens. */
export function eagerDiffPaths({ files }: Pick<CapturedChanges, "files">): ReadonlySet<string> {
  const paths = new Set<string>();
  let total = 0;
  for (const file of files) {
    const count = changedLines(file);
    if (count === 0 || count > LONG_FILE_LINES) continue;
    if (paths.size === EAGER_FILES || total + count > EAGER_LINES) break;
    paths.add(file.path);
    total += count;
  }
  // Without changed lines, only the head of its patch says what happened to a file.
  for (const file of files) {
    if (paths.size === EAGER_FILES) break;
    if (file.lines && changedLines(file) === 0) paths.add(file.path);
  }
  return paths;
}

export type FilePatch =
  | { readonly state: "reading" }
  | { readonly state: "failed" }
  | { readonly state: "read"; readonly change: DeliveryChange };

/** `patches` holds the files that were asked for, `whole` the long ones to show to their end. */
export function reviewDiffView(
  changes: CapturedChanges,
  patches: ReadonlyMap<string, FilePatch>,
  whole: ReadonlySet<string>,
): ReviewDiffView {
  const eager = eagerDiffPaths(changes);
  const [first, ...rest] = changes.files.map((file) =>
    fileView(file, patches.get(file.path), eager.has(file.path), whole.has(file.path)),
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

function noPatchText(reason: "not_text" | "too_long" | "gone", path: string): string {
  switch (reason) {
    case "not_text":
      return "Not a text file. Its lines cannot be shown.";
    case "too_long":
      return `This change is too long to show here. To see it, open ${path} where the agent worked.`;
    case "gone":
      return "This change is no longer on the computer.";
  }
}

const NO_LINES_IN = {
  added: "It is empty.",
  deleted: "It was empty.",
  modified: "No lines were changed.",
  renamed: "No lines were changed.",
} as const;

function fileView(
  file: ChangedFile,
  patch: FilePatch | undefined,
  eager: boolean,
  whole: boolean,
): ReviewFileView {
  const { kind, lines } = file;
  const change = patch?.state === "read" ? patch.change : undefined;
  const text = change && "patch" in change ? change.patch : undefined;
  const fact = fileFact(file, text);
  const about = { path: file.path, ...(fact && { fact }) };
  if (!lines) return { ...about, kind: PICTURE.test(file.path) ? "picture" : "binary" };
  if (changedLines(file) === 0) return { ...about, kind: "unread", reason: NO_LINES_IN[kind] };
  if (change && "noPatch" in change)
    return { ...about, kind: "unread", reason: noPatchText(change.noPatch, file.path) };
  if (text !== undefined) {
    const hunks = parsePatch(text);
    return {
      ...about,
      kind: "lines",
      ...lines,
      ...(whole ? { hunks, cutLines: 0 } : cutHunks(hunks)),
    };
  }
  return {
    ...about,
    kind: patch?.state === "failed" ? "failed" : isLong(file) ? "long" : "later",
    ...lines,
    reading: patch?.state === "reading" || (patch === undefined && eager),
  };
}

const isLong = (file: ChangedFile) => changedLines(file) > LONG_FILE_LINES;

/** What happened to a file besides its lines. Undefined when only lines changed. */
function fileFact(file: ChangedFile, patch: string | undefined): string | undefined {
  const { kind, previousPath } = file;
  const what = {
    added: "New file",
    deleted: "Deleted",
    renamed: previousPath === undefined ? "Renamed" : `Renamed from ${previousPath}`,
    modified: undefined,
  }[kind];
  const mode = patch === undefined ? undefined : modeFact(patch);
  const unnamed =
    kind === "modified" && file.lines && changedLines(file) === 0
      ? "Permissions changed"
      : undefined;
  return [what, mode ?? unnamed].filter(Boolean).join(" \u00b7 ") || undefined;
}

const PROGRAM = "100755";
const LINK = "120000";

function modeFact(patch: string): string | undefined {
  // The lines of the file come after the first hunk, and they can hold any words.
  const head = patch.split(/^@@ /mu, 1)[0] ?? "";
  const mode = (name: string) => new RegExp(`^${name} mode (\\d+)$`, "mu").exec(head)?.[1];
  const created = mode("new file");
  if (created === PROGRAM) return "Can be run as a program";
  if (created === LINK) return "A link to another file";
  const [before, after] = [mode("old"), mode("new")];
  if (before === after) return undefined;
  if (after === PROGRAM) return "Can be run as a program now";
  if (before === PROGRAM) return "Can no longer be run as a program";
  return undefined;
}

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
    cutLines += hunk.lines.length - lines.length;
    if (lines.length > 0) shown.push({ ...hunk, lines });
  }
  return { hunks: shown, cutLines };
}

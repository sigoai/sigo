import { lstat, open, readFile, realpath, stat } from "node:fs/promises";
import { dirname, resolve, sep } from "node:path";

import { createReadOnlyGitRunner, type ReadOnlyGitRunner } from "@sigo/environment/server";

import {
  FILES_DIFF_DEADLINE_MS,
  FILES_DIFF_MAX_BYTES,
  isSensitiveFilePath,
  validateRelativePath,
  type FilesDiffHunk,
  type FilesDiffHunkLine,
  type FilesDiffStatus,
  type FilesFileDiffMeta,
} from "../contract.ts";
import { classifyFileBytes } from "./file-classification.ts";
import { parsePorcelainV2Status } from "./git-changes.ts";
import {
  FilesServiceError,
  type ResolvedWorktreeRoot,
  type WorktreeDiffOptions,
  type WorktreeDiffResult,
} from "./worktree-source.ts";

// Hardened server-side unified diff runner & parser relative to HEAD (ADR-0038, ADR-0039, SIGO-428):
// - Runs `git --no-optional-locks diff --no-ext-diff --no-textconv --no-color -U3 HEAD -- <path>` via the shared hardened runner.
// - Synthesizes untracked text files as a single all-added hunk.
// - Enforces the 512 KiB ceiling (oversized files return `oversized: true` with zero hunks) and binary suppression.
// - Parses unified diff strictly on the server into structured `FilesDiffHunk[]`; clients never parse patches.

const SNIFF_BYTES = 8 * 1024;
/** Buffer cap for raw `git diff` stdout (2 MiB, sufficient for a 512 KiB complete rewrite). */
const DIFF_MAX_BUFFER_BYTES = 2 * 1024 * 1024;
/** Git's canonical empty tree hash for repositories with an unborn HEAD. */
const GIT_EMPTY_TREE_HASH = "4b825dc642cb6eb9a060e54bf8d69288fbee4904";

const HUNK_HEADER_RE = /^@@ -(\d+)(?:,(\d+))? \+(\d+)(?:,(\d+))? @@(.*)$/;
const utf8Lenient = new TextDecoder("utf-8", { fatal: false });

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

function isInsideRoot(rootRealPath: string, candidatePath: string): boolean {
  if (candidatePath === rootRealPath) return true;
  const prefix = rootRealPath.endsWith(sep) ? rootRealPath : `${rootRealPath}${sep}`;
  return candidatePath.startsWith(prefix);
}

function checkAborted(signal: AbortSignal): void {
  if (signal.aborted) {
    throw new FilesServiceError("cancelled", "Operation cancelled.");
  }
}

function isUnbornHeadDiffFailure(stderr: string): boolean {
  return /ambiguous argument 'HEAD'|unknown revision|bad revision 'HEAD'/i.test(stderr);
}

function isMaxBufferFailure(stderr: string): boolean {
  return /maxbuffer|truncated/i.test(stderr);
}

function estimateRemovedBytes(hunks: readonly FilesDiffHunk[]): number {
  let bytes = 0;
  for (const hunk of hunks) {
    for (const line of hunk.lines) {
      if (line.kind === "remove") {
        bytes += Buffer.byteLength(line.text, "utf8") + 1;
      }
    }
  }
  return bytes;
}

async function readHeadBytes(filePath: string, signal: AbortSignal): Promise<Uint8Array> {
  checkAborted(signal);
  const handle = await open(filePath, "r");
  try {
    const buf = Buffer.alloc(SNIFF_BYTES);
    const { bytesRead } = await handle.read(buf, 0, SNIFF_BYTES, 0);
    return buf.subarray(0, bytesRead);
  } finally {
    await handle.close().catch(() => undefined);
  }
}

async function verifyMissingAncestorInsideRoot(
  rootRealPath: string,
  candidatePath: string,
): Promise<void> {
  let cursor = dirname(candidatePath);
  while (cursor.length >= rootRealPath.length && cursor !== dirname(cursor)) {
    try {
      const realAncestor = await realpath(cursor);
      if (!isInsideRoot(rootRealPath, realAncestor)) {
        throw new FilesServiceError("outside_root", "Target path escapes the Files root.");
      }
      return;
    } catch (error) {
      if (error instanceof FilesServiceError) throw error;
      const code = error && typeof error === "object" && "code" in error ? error.code : undefined;
      if (code === "ENOENT") {
        cursor = dirname(cursor);
        continue;
      }
      return;
    }
  }
}

/** Shared helper running hardened `git diff --no-ext-diff --no-textconv --no-color -U3 HEAD -- <path>` with unborn-HEAD fallback. */
export async function runHardenedFileDiff(
  git: ReadOnlyGitRunner,
  rootPath: string,
  relativePath: string,
  signal: AbortSignal,
  deadlineMs: number = FILES_DIFF_DEADLINE_MS,
): Promise<{ readonly oversized: boolean; readonly stdout: string }> {
  const diffArgs = [
    "--no-optional-locks",
    "diff",
    "--no-ext-diff",
    "--no-textconv",
    "--no-color",
    "-U3",
    "HEAD",
    "--",
    relativePath,
  ];
  const first = await git.run(diffArgs, rootPath, {
    timeoutMs: deadlineMs,
    maxBuffer: DIFF_MAX_BUFFER_BYTES,
    signal,
  });
  if (first.ok) {
    return { oversized: false, stdout: first.stdout };
  }
  if (first.reason === "timeout") {
    throw new FilesServiceError("timeout", "Git diff timed out.");
  }
  if (first.reason === "aborted") {
    throw new FilesServiceError("cancelled", "Operation cancelled.");
  }
  if (first.reason === "failed" && isMaxBufferFailure(first.stderr)) {
    return { oversized: true, stdout: "" };
  }
  if (first.reason === "failed" && isUnbornHeadDiffFailure(first.stderr)) {
    const emptyTree = await git.run(
      [
        "--no-optional-locks",
        "diff",
        "--no-ext-diff",
        "--no-textconv",
        "--no-color",
        "-U3",
        GIT_EMPTY_TREE_HASH,
        "--",
        relativePath,
      ],
      rootPath,
      {
        timeoutMs: deadlineMs,
        maxBuffer: DIFF_MAX_BUFFER_BYTES,
        signal,
      },
    );
    if (emptyTree.ok) {
      return { oversized: false, stdout: emptyTree.stdout };
    }
    if (emptyTree.reason === "timeout") {
      throw new FilesServiceError("timeout", "Git diff timed out.");
    }
    if (emptyTree.reason === "aborted") {
      throw new FilesServiceError("cancelled", "Operation cancelled.");
    }
    if (emptyTree.reason === "failed" && isMaxBufferFailure(emptyTree.stderr)) {
      return { oversized: true, stdout: "" };
    }
  }
  throw new FilesServiceError("unavailable", "Could not compute Git diff.");
}

/** Build a `FilesFileDiffMeta` record cleanly with canonical defaults. */
export function buildFileDiffMeta(input: {
  readonly root: string;
  readonly path: string;
  readonly status: FilesDiffStatus;
  readonly added: number;
  readonly removed: number;
  readonly binary: boolean;
  readonly oversized: boolean;
  readonly untracked: boolean;
  readonly revision: number;
}): FilesFileDiffMeta {
  return {
    root: input.root,
    path: input.path,
    status: input.status,
    added: input.added,
    removed: input.removed,
    binary: input.binary,
    oversized: input.oversized,
    untracked: input.untracked,
    sensitive: isSensitiveFilePath(input.path),
    revision: input.revision,
  };
}

/**
 * Compute a structured unified diff relative to HEAD for a local worktree file.
 * Enforces path containment, 512 KiB diff ceiling, binary suppression, and untracked synthesis.
 */
export async function computeLocalFileDiff(
  root: ResolvedWorktreeRoot,
  relativePath: string,
  options: WorktreeDiffOptions,
  gitRunner?: ReadOnlyGitRunner,
): Promise<WorktreeDiffResult> {
  const { rootHandle, revision, signal } = options;
  checkAborted(signal);

  if (root.kind !== "git") {
    throw new FilesServiceError("unavailable", "Diff is only available inside a Git repository.");
  }

  const checked = validateRelativePath(relativePath);
  if (!checked.ok || checked.path === "") {
    throw new FilesServiceError(
      checked.ok ? "not_file" : "invalid_path",
      checked.ok ? "Path is a directory." : checked.reason,
    );
  }

  const candidate = resolve(root.rootPath, checked.path);
  if (!isInsideRoot(root.rootPath, candidate)) {
    throw new FilesServiceError("outside_root", "Target path escapes the Files root.");
  }

  let localFile: { readonly realPath: string; readonly size: number } | undefined;
  try {
    await lstat(candidate);
    const realTarget = await realpath(candidate);
    if (!isInsideRoot(root.rootPath, realTarget)) {
      throw new FilesServiceError("outside_root", "Target realpath escapes the Files root.");
    }
    const info = await stat(realTarget);
    if (info.isDirectory()) {
      throw new FilesServiceError("not_file", "Path is a directory.");
    }
    if (info.isFile()) {
      localFile = { realPath: realTarget, size: info.size };
    }
  } catch (error) {
    if (error instanceof FilesServiceError) throw error;
    const code = error && typeof error === "object" && "code" in error ? error.code : undefined;
    if (code === "ENOENT") {
      await verifyMissingAncestorInsideRoot(root.rootPath, candidate);
    } else if (code === "EACCES" || code === "EPERM") {
      throw new FilesServiceError("unavailable", "Permission denied.");
    } else {
      throw new FilesServiceError("internal_error", "Failed to inspect target file.");
    }
  }

  const git = gitRunner ?? createReadOnlyGitRunner();
  const statusResult = await git.run(
    [
      "--no-optional-locks",
      "status",
      "--porcelain=v2",
      "-z",
      "--untracked-files=all",
      "--no-renames",
      "--",
      checked.path,
    ],
    root.rootPath,
    { timeoutMs: FILES_DIFF_DEADLINE_MS, signal },
  );
  checkAborted(signal);
  if (!statusResult.ok) {
    if (statusResult.reason === "timeout") {
      throw new FilesServiceError("timeout", "Git status timed out.");
    }
    if (statusResult.reason === "aborted") {
      throw new FilesServiceError("cancelled", "Operation cancelled.");
    }
    throw new FilesServiceError("unavailable", "Could not inspect Git status.");
  }

  const parsedEntries = parsePorcelainV2Status(statusResult.stdout);
  const statusEntry = parsedEntries.find((entry) => entry.path === checked.path);

  // Case 1: Untracked file -> synthesize all-added hunk on the server (unless binary or > 512 KiB).
  if (statusEntry?.untracked) {
    if (!localFile) {
      throw new FilesServiceError("not_found", "File not found.");
    }
    if (localFile.size > FILES_DIFF_MAX_BYTES) {
      const sample = await readHeadBytes(localFile.realPath, signal);
      const classified = await classifyFileBytes(sample, localFile.size);
      const isBinary = classified.kind !== "text";
      return {
        meta: buildFileDiffMeta({
          root: rootHandle,
          path: checked.path,
          status: "untracked",
          added: 0,
          removed: 0,
          binary: isBinary,
          oversized: !isBinary,
          untracked: true,
          revision,
        }),
        hunks: [],
      };
    }

    const bytes = await readFile(localFile.realPath, { signal });
    const sample = bytes.subarray(0, Math.min(bytes.byteLength, SNIFF_BYTES));
    const classified = await classifyFileBytes(sample, bytes.byteLength);
    if (classified.kind !== "text") {
      return {
        meta: buildFileDiffMeta({
          root: rootHandle,
          path: checked.path,
          status: "untracked",
          added: 0,
          removed: 0,
          binary: true,
          oversized: false,
          untracked: true,
          revision,
        }),
        hunks: [],
      };
    }

    const text = utf8Lenient.decode(bytes);
    const synthesized = synthesizeUntrackedDiff(text);
    return {
      meta: buildFileDiffMeta({
        root: rootHandle,
        path: checked.path,
        status: "untracked",
        added: synthesized.added,
        removed: synthesized.removed,
        binary: false,
        oversized: false,
        untracked: true,
        revision,
      }),
      hunks: synthesized.hunks,
    };
  }

  // Case 2: Neither on disk nor present in Git working-tree status -> verify not missing.
  if (!statusEntry && !localFile) {
    throw new FilesServiceError("not_found", "File not found.");
  }

  const fallbackStatus: FilesDiffStatus = statusEntry ? statusEntry.status : "unchanged";

  // Case 3: Existing working-tree file exceeds 512 KiB ceiling -> skip running `git diff`.
  if (localFile && localFile.size > FILES_DIFF_MAX_BYTES) {
    const sample = await readHeadBytes(localFile.realPath, signal);
    const classified = await classifyFileBytes(sample, localFile.size);
    const isBinary = classified.kind !== "text";
    return {
      meta: buildFileDiffMeta({
        root: rootHandle,
        path: checked.path,
        status: fallbackStatus,
        added: 0,
        removed: 0,
        binary: isBinary,
        oversized: !isBinary,
        untracked: false,
        revision,
      }),
      hunks: [],
    };
  }

  // Case 4: Tracked / staged / deleted / unchanged file -> run hardened `git diff` against HEAD.
  const diffRaw = await runHardenedFileDiff(git, root.rootPath, checked.path, signal);
  if (diffRaw.oversized) {
    return {
      meta: buildFileDiffMeta({
        root: rootHandle,
        path: checked.path,
        status: fallbackStatus === "unchanged" ? "modified" : fallbackStatus,
        added: 0,
        removed: 0,
        binary: false,
        oversized: true,
        untracked: false,
        revision,
      }),
      hunks: [],
    };
  }

  const parsed = parseUnifiedDiff(diffRaw.stdout);
  const resolvedStatus: FilesDiffStatus =
    statusEntry?.status ??
    parsed.detectedStatus ??
    (parsed.hunks.length > 0 || parsed.binary ? "modified" : "unchanged");

  if (parsed.binary) {
    return {
      meta: buildFileDiffMeta({
        root: rootHandle,
        path: checked.path,
        status: resolvedStatus,
        added: 0,
        removed: 0,
        binary: true,
        oversized: false,
        untracked: false,
        revision,
      }),
      hunks: [],
    };
  }

  // Deleted file whose HEAD version exceeded 512 KiB also reports oversized without diff hunks.
  if (resolvedStatus === "deleted" && estimateRemovedBytes(parsed.hunks) > FILES_DIFF_MAX_BYTES) {
    return {
      meta: buildFileDiffMeta({
        root: rootHandle,
        path: checked.path,
        status: "deleted",
        added: 0,
        removed: 0,
        binary: false,
        oversized: true,
        untracked: false,
        revision,
      }),
      hunks: [],
    };
  }

  return {
    meta: buildFileDiffMeta({
      root: rootHandle,
      path: checked.path,
      status: resolvedStatus,
      added: parsed.added,
      removed: parsed.removed,
      binary: false,
      oversized: false,
      untracked: false,
      revision,
    }),
    hunks: parsed.hunks,
  };
}

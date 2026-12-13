import { lstat, readFile, realpath, stat } from "node:fs/promises";
import { resolve } from "node:path";

import { createReadOnlyGitRunner, type ReadOnlyGitRunner } from "@sigo/environment/server";

import {
  FILES_DIFF_DEADLINE_MS,
  FILES_DIFF_MAX_BYTES,
  validateRelativePath,
  type FilesDiffHunk,
  type FilesDiffStatus,
} from "../contract.ts";
import { classifyFileBytes } from "./file-classification.ts";
import { parsePorcelainV2Status } from "./git-changes.ts";
import { parseUnifiedDiff, synthesizeUntrackedDiff } from "./git-diff-parse.ts";
import { isInsideRoot, readHeadBytes, SNIFF_BYTES } from "./git-diff-runner.ts";
import {
  checkAborted,
  runHardenedFileDiff,
  verifyMissingAncestorInsideRoot,
} from "./git-diff-runner.ts";
import { buildFileDiffMeta } from "./git-diff-runner.ts";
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

const utf8Lenient = new TextDecoder("utf-8", { fatal: false });

export { parseUnifiedDiff, synthesizeUntrackedDiff } from "./git-diff-parse.ts";
export type { ParsedUnifiedDiff, SynthesizedUntrackedDiff } from "./git-diff-parse.ts";
export { buildFileDiffMeta, runHardenedFileDiff } from "./git-diff-runner.ts";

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

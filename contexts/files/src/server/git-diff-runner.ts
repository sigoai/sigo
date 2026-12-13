import { open, realpath } from "node:fs/promises";
import { dirname, sep } from "node:path";

import type { ReadOnlyGitRunner } from "@sigo/environment/server";

import {
  FILES_DIFF_DEADLINE_MS,
  isSensitiveFilePath,
  type FilesDiffStatus,
  type FilesFileDiffMeta,
} from "../contract.ts";
import { FilesServiceError } from "./worktree-source.ts";

// Hardened `git diff` runner relative to HEAD (ADR-0038, ADR-0039, SIGO-428).

export const SNIFF_BYTES: number = 8 * 1024;
/** Buffer cap for raw `git diff` stdout (2 MiB, sufficient for a 512 KiB complete rewrite). */
const DIFF_MAX_BUFFER_BYTES = 2 * 1024 * 1024;
/** Git's canonical empty tree hash for repositories with an unborn HEAD. */
const GIT_EMPTY_TREE_HASH = "4b825dc642cb6eb9a060e54bf8d69288fbee4904";

export function isInsideRoot(rootRealPath: string, candidatePath: string): boolean {
  if (candidatePath === rootRealPath) return true;
  const prefix = rootRealPath.endsWith(sep) ? rootRealPath : `${rootRealPath}${sep}`;
  return candidatePath.startsWith(prefix);
}

export function checkAborted(signal: AbortSignal): void {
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

export async function readHeadBytes(filePath: string, signal: AbortSignal): Promise<Uint8Array> {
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

export async function verifyMissingAncestorInsideRoot(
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

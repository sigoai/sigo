import { lstat, readFile } from "node:fs/promises";
import { resolve, sep } from "node:path";

import { createReadOnlyGitRunner, type ReadOnlyGitRunner } from "@sigo/environment/server";

import {
  FILES_CHANGES_DEADLINE_MS,
  FILES_CHANGES_MAX_ENTRIES,
  validateRelativePath,
  type FilesChangeEntry,
  type FilesChangesSnapshot,
  type FilesChangeStatus,
  type FilesChangesUnavailableReason,
} from "../contract.ts";

// Hardened Git working-tree change computation and pure porcelain v2 / numstat parsers (ADR-0038, SIGO-422).

const GIT_MAX_BUFFER_BYTES = 8 * 1024 * 1024;
const UNTRACKED_LINE_COUNT_MAX_FILES = 200;
const UNTRACKED_LINE_COUNT_MAX_BYTES = 512 * 1024;
/** Git's canonical empty tree object hash, used as fallback when a repository has an unborn HEAD. */
const GIT_EMPTY_TREE_HASH = "4b825dc642cb6eb9a060e54bf8d69288fbee4904";

export interface ParsedStatusEntry {
  readonly path: string;
  readonly status: FilesChangeStatus;
  readonly untracked: boolean;
}

export interface ParsedNumstatEntry {
  readonly added: number | null;
  readonly removed: number | null;
  readonly binary: boolean;
}

export interface ComputeWorkingTreeChangesOptions {
  readonly rootHandle: string;
  readonly rootPath: string;
  readonly gitRunner?: ReadOnlyGitRunner | undefined;
  /** Optional override for counting lines in untracked files (remote machines pass a non-local counter). */
  readonly countUntrackedFile?:
    | ((relPath: string, signal: AbortSignal) => Promise<ParsedNumstatEntry>)
    | undefined;
  readonly deadlineMs?: number | undefined;
  readonly maxEntries?: number | undefined;
  readonly signal?: AbortSignal | undefined;
}

export type ComputeWorkingTreeChangesResult =
  | { readonly ok: true; readonly snapshot: FilesChangesSnapshot }
  | { readonly ok: false; readonly reason: FilesChangesUnavailableReason | "aborted" };

function indexOfNthSpace(text: string, count: number): number {
  let pos = -1;
  for (let i = 0; i < count; i += 1) {
    pos = text.indexOf(" ", pos + 1);
    if (pos < 0) return -1;
  }
  return pos;
}

function classifyOrdinaryXY(xy: string): FilesChangeStatus {
  const staged = xy[0] ?? ".";
  const unstaged = xy[1] ?? ".";
  if (staged === "A" && unstaged !== "D") return "added";
  if (staged === "D" || unstaged === "D") return "deleted";
  return "modified";
}

function classifyUnmergedXY(xy: string): FilesChangeStatus {
  if (xy === "AA") return "added";
  if (xy === "DD") return "deleted";
  return "modified";
}

/**
 * Parse NUL-terminated `git status --porcelain=v2 -z --untracked-files=all --no-renames` output.
 * Produces canonically sorted root-relative entries without quoting or truncating paths.
 */
export function parsePorcelainV2Status(stdout: string): readonly ParsedStatusEntry[] {
  if (stdout.length === 0) return [];
  const tokens = stdout.split("\0");
  const byPath = new Map<string, ParsedStatusEntry>();

  const record = (rawPath: string, status: FilesChangeStatus, untracked: boolean): void => {
    const checked = validateRelativePath(rawPath);
    if (!checked.ok || checked.path.length === 0) return;
    if (checked.path === ".git" || checked.path.startsWith(".git/")) return;

    const existing = byPath.get(checked.path);
    if (existing) {
      // Staged delete (`D.`) paired with an untracked file of the same name represents a modification relative to HEAD.
      if (
        (existing.status === "deleted" && untracked) ||
        (existing.untracked && status === "deleted")
      ) {
        byPath.set(checked.path, { path: checked.path, status: "modified", untracked: false });
        return;
      }
      if (!untracked) {
        byPath.set(checked.path, { path: checked.path, status, untracked: false });
      }
      return;
    }

    byPath.set(checked.path, { path: checked.path, status, untracked });
  };

  for (let i = 0; i < tokens.length; i += 1) {
    const token = tokens[i];
    if (!token || token.length === 0) continue;

    if (token.startsWith("1 ")) {
      // 1 <XY> <sub> <mH> <mI> <mW> <hH> <hI> <path>
      const pathStart = indexOfNthSpace(token, 8);
      if (pathStart < 0) continue;
      const xy = token.slice(2, 4);
      record(token.slice(pathStart + 1), classifyOrdinaryXY(xy), false);
    } else if (token.startsWith("2 ")) {
      // 2 <XY> <sub> <mH> <mI> <mW> <hH> <hI> <X><score> <path>\0<origPath>\0
      const pathStart = indexOfNthSpace(token, 9);
      if (pathStart >= 0) {
        const xy = token.slice(2, 4);
        record(token.slice(pathStart + 1), classifyOrdinaryXY(xy), false);
      }
      // Consume the paired <origPath> token so the cursor stays aligned.
      i += 1;
    } else if (token.startsWith("u ")) {
      // u <XY> <sub> <m1> <m2> <m3> <mW> <h1> <h2> <h3> <path>
      const pathStart = indexOfNthSpace(token, 10);
      if (pathStart < 0) continue;
      const xy = token.slice(2, 4);
      record(token.slice(pathStart + 1), classifyUnmergedXY(xy), false);
    } else if (token.startsWith("? ")) {
      record(token.slice(2), "added", true);
    }
  }

  return [...byPath.values()].sort((left, right) =>
    left.path < right.path ? -1 : left.path > right.path ? 1 : 0,
  );
}

/**
 * Parse NUL-terminated `git diff --numstat -z HEAD` output into a path-keyed map of line deltas.
 * Handles binary markers (`-\t-`) and `-z` rename triples (`<add>\t<del>\t\0<old>\0<new>\0`).
 */
export function parseDiffNumstat(stdout: string): ReadonlyMap<string, ParsedNumstatEntry> {
  const result = new Map<string, ParsedNumstatEntry>();
  if (stdout.length === 0) return result;
  const tokens = stdout.split("\0");

  for (let i = 0; i < tokens.length; i += 1) {
    const token = tokens[i];
    if (!token || token.length === 0) continue;

    const firstTab = token.indexOf("\t");
    if (firstTab < 0) continue;
    const secondTab = token.indexOf("\t", firstTab + 1);
    if (secondTab < 0) continue;

    const addedRaw = token.slice(0, firstTab);
    const removedRaw = token.slice(firstTab + 1, secondTab);
    let rawPath = token.slice(secondTab + 1);

    if (rawPath.length === 0) {
      // Rename entry under `-z`: followed by <oldPath>\0<newPath>\0.
      const newPath = tokens[i + 2];
      i += 2;
      if (!newPath) continue;
      rawPath = newPath;
    }

    const checked = validateRelativePath(rawPath);
    if (!checked.ok || checked.path.length === 0) continue;

    if (addedRaw === "-" || removedRaw === "-") {
      result.set(checked.path, { added: null, removed: null, binary: true });
      continue;
    }

    const added = Number.parseInt(addedRaw, 10);
    const removed = Number.parseInt(removedRaw, 10);
    if (!Number.isFinite(added) || !Number.isFinite(removed) || added < 0 || removed < 0) {
      continue;
    }
    result.set(checked.path, { added, removed, binary: false });
  }

  return result;
}

function isInsideRoot(rootPath: string, candidate: string): boolean {
  if (candidate === rootPath) return true;
  const prefix = rootPath.endsWith(sep) ? rootPath : `${rootPath}${sep}`;
  return candidate.startsWith(prefix);
}

async function countUntrackedFileLines(
  rootPath: string,
  relPath: string,
  signal: AbortSignal,
): Promise<ParsedNumstatEntry> {
  const absolute = resolve(rootPath, relPath);
  if (!isInsideRoot(rootPath, absolute)) {
    return { added: null, removed: null, binary: false };
  }
  try {
    const info = await lstat(absolute);
    if (!info.isFile() || info.isSymbolicLink() || info.size > UNTRACKED_LINE_COUNT_MAX_BYTES) {
      return { added: null, removed: null, binary: false };
    }
    if (info.size === 0) {
      return { added: 0, removed: 0, binary: false };
    }
    const bytes = await readFile(absolute, { signal });
    // Treat any NUL byte as binary (matches Git's binary heuristic for line counting).
    if (bytes.includes(0)) {
      return { added: null, removed: null, binary: true };
    }
    let lines = 0;
    for (let i = 0; i < bytes.length; i += 1) {
      if (bytes[i] === 0x0a) lines += 1;
    }
    if (bytes[bytes.length - 1] !== 0x0a) {
      lines += 1;
    }
    return { added: lines, removed: 0, binary: false };
  } catch {
    return { added: null, removed: null, binary: false };
  }
}

function isUnbornHeadDiffFailure(stderr: string): boolean {
  return /ambiguous argument 'HEAD'|unknown revision|bad revision 'HEAD'/i.test(stderr);
}

/**
 * Compute working-tree changes relative to `HEAD` using the hardened read-only Git runner.
 * Enforces a single shared deadline (default 10 s) across `status` and `diff --numstat`.
 */
export async function computeWorkingTreeChanges(
  options: ComputeWorkingTreeChangesOptions,
): Promise<ComputeWorkingTreeChangesResult> {
  const git = options.gitRunner ?? createReadOnlyGitRunner();
  const deadlineMs = options.deadlineMs ?? FILES_CHANGES_DEADLINE_MS;
  const maxEntries = options.maxEntries ?? FILES_CHANGES_MAX_ENTRIES;

  if (options.signal?.aborted) {
    return { ok: false, reason: "aborted" };
  }

  const deadline = new AbortController();
  let timedOut = false;
  const timer =
    deadlineMs > 0
      ? setTimeout(() => {
          timedOut = true;
          deadline.abort();
        }, deadlineMs)
      : undefined;

  const opSignal = options.signal
    ? AbortSignal.any([options.signal, deadline.signal])
    : deadline.signal;

  try {
    const [statusResult, diffResult] = await Promise.all([
      git.run(
        [
          "--no-optional-locks",
          "status",
          "--porcelain=v2",
          "-z",
          "--untracked-files=all",
          "--no-renames",
        ],
        options.rootPath,
        {
          timeoutMs: deadlineMs,
          maxBuffer: GIT_MAX_BUFFER_BYTES,
          signal: opSignal,
        },
      ),
      git.run(["--no-optional-locks", "diff", "--numstat", "-z", "HEAD"], options.rootPath, {
        timeoutMs: deadlineMs,
        maxBuffer: GIT_MAX_BUFFER_BYTES,
        signal: opSignal,
      }),
    ]);

    if (timedOut) {
      return { ok: false, reason: "timeout" };
    }
    if (options.signal?.aborted) {
      return { ok: false, reason: "aborted" };
    }
    if (!statusResult.ok) {
      if (statusResult.reason === "timeout") return { ok: false, reason: "timeout" };
      if (statusResult.reason === "aborted") return { ok: false, reason: "aborted" };
      return { ok: false, reason: "failed" };
    }

    let numstatStdout = "";
    if (diffResult.ok) {
      numstatStdout = diffResult.stdout;
    } else if (diffResult.reason === "timeout") {
      return { ok: false, reason: "timeout" };
    } else if (diffResult.reason === "aborted") {
      return { ok: false, reason: "aborted" };
    } else if (diffResult.reason === "failed" && isUnbornHeadDiffFailure(diffResult.stderr)) {
      const emptyTreeDiff = await git.run(
        ["--no-optional-locks", "diff", "--numstat", "-z", GIT_EMPTY_TREE_HASH],
        options.rootPath,
        {
          timeoutMs: deadlineMs,
          maxBuffer: GIT_MAX_BUFFER_BYTES,
          signal: opSignal,
        },
      );
      if (timedOut) return { ok: false, reason: "timeout" };
      if (options.signal?.aborted) return { ok: false, reason: "aborted" };
      if (emptyTreeDiff.ok) {
        numstatStdout = emptyTreeDiff.stdout;
      }
    } else {
      return { ok: false, reason: "failed" };
    }

    const parsedStatus = parsePorcelainV2Status(statusResult.stdout);
    const numstatByPath = parseDiffNumstat(numstatStdout);
    const truncated = parsedStatus.length > maxEntries;
    const bounded = truncated ? parsedStatus.slice(0, maxEntries) : parsedStatus;

    let untrackedCounted = 0;
    const entries: FilesChangeEntry[] = [];
    let totalAdded = 0;
    let totalRemoved = 0;

    for (const item of bounded) {
      if (timedOut) return { ok: false, reason: "timeout" };
      if (options.signal?.aborted) return { ok: false, reason: "aborted" };

      let stat = numstatByPath.get(item.path);
      if (!stat && item.untracked && untrackedCounted < UNTRACKED_LINE_COUNT_MAX_FILES) {
        untrackedCounted += 1;
        stat = options.countUntrackedFile
          ? await options.countUntrackedFile(item.path, opSignal)
          : await countUntrackedFileLines(options.rootPath, item.path, opSignal);
      }

      const added = stat ? stat.added : item.untracked ? null : 0;
      const removed = stat ? stat.removed : item.untracked ? null : 0;
      const binary = stat?.binary === true;

      if (added !== null) totalAdded += added;
      if (removed !== null) totalRemoved += removed;

      entries.push({
        path: item.path,
        status: item.status,
        ...(item.untracked ? { untracked: true } : {}),
        ...(binary ? { binary: true } : {}),
        added,
        removed,
      });
    }

    return {
      ok: true,
      snapshot: {
        root: options.rootHandle,
        isGitRepo: true,
        entries,
        summary: {
          fileCount: entries.length,
          added: totalAdded,
          removed: totalRemoved,
        },
        ...(truncated ? { truncated: true } : {}),
        unavailable: false,
      },
    };
  } finally {
    if (timer !== undefined) clearTimeout(timer);
  }
}

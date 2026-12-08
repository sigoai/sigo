import { readFile } from "node:fs/promises";
import { join } from "node:path";

import {
  createReadOnlyGitRunner,
  type ReadOnlyGitResult,
  type ReadOnlyGitRunOptions,
  type ReadOnlyGitRunner,
} from "@sigo/environment/server";

import type { BotProofFileChange } from "../contract.ts";

const DEFAULT_TIMEOUT_MS = 5_000;
const DEFAULT_MAX_FILE_DIFF_BYTES = 64 * 1024;
const DEFAULT_MAX_FILES = 100;
const MAX_BUFFER_BYTES = 8 * 1024 * 1024;

export type CapturedWorktreeDiffUnavailableReason = "timeout" | "aborted" | "failed";

export interface CapturedWorktreeDiff {
  readonly additions: number;
  readonly deletions: number;
  readonly files: readonly BotProofFileChange[];
  readonly totalFiles: number;
  /** Present when git diff capture timed out, was aborted, or failed unexpectedly. */
  readonly unavailable?: true | undefined;
  readonly unavailableReason?: CapturedWorktreeDiffUnavailableReason | undefined;
}

export interface CaptureWorktreeDiffOptions {
  readonly timeoutMs?: number | undefined;
  readonly maxFileDiffBytes?: number | undefined;
  readonly maxFiles?: number | undefined;
  readonly signal?: AbortSignal | undefined;
  readonly git?: ReadOnlyGitRunner | undefined;
}

const EMPTY_DIFF: CapturedWorktreeDiff = {
  additions: 0,
  deletions: 0,
  files: [],
  totalFiles: 0,
};

function unavailableDiff(reason: CapturedWorktreeDiffUnavailableReason): CapturedWorktreeDiff {
  return {
    additions: 0,
    deletions: 0,
    files: [],
    totalFiles: 0,
    unavailable: true,
    unavailableReason: reason,
  };
}

function toUnavailableReason(
  result: Exclude<ReadOnlyGitResult, { readonly ok: true }>,
): CapturedWorktreeDiffUnavailableReason {
  if (result.reason === "timeout") return "timeout";
  if (result.reason === "aborted") return "aborted";
  return "failed";
}

function isBinaryBuffer(buf: Buffer): boolean {
  const sampleLen = Math.min(buf.length, 8192);
  for (let i = 0; i < sampleLen; i += 1) {
    if (buf[i] === 0) return true;
  }
  return false;
}

function countLines(text: string): number {
  if (text.length === 0) return 0;
  let count = 1;
  for (let i = 0; i < text.length; i += 1) {
    if (text.charCodeAt(i) === 10 && i < text.length - 1) count += 1;
  }
  return count;
}

function buildAddedUnifiedDiff(filePath: string, content: string): string {
  const lines = content.split("\n");
  if (lines.length > 0 && lines[lines.length - 1] === "") lines.pop();
  const header = `--- /dev/null\n+++ b/${filePath}\n@@ -0,0 +1,${lines.length} @@`;
  return [header, ...lines.map((line) => `+${line}`)].join("\n");
}

function parseNameStatus(raw: string): Map<string, "modified" | "added" | "deleted" | "renamed"> {
  const map = new Map<string, "modified" | "added" | "deleted" | "renamed">();
  for (const line of raw.split("\n")) {
    if (!line.trim()) continue;
    const parts = line.split("\t");
    const code = parts[0]?.[0];
    const path = parts.length >= 3 ? parts[2] : parts[1];
    if (!path) continue;
    if (code === "A") map.set(path, "added");
    else if (code === "D") map.set(path, "deleted");
    else if (code === "R") map.set(path, "renamed");
    else map.set(path, "modified");
  }
  return map;
}

/**
 * Safely capture read-only git changes in a worktree relative to HEAD via the unified
 * hardened git runner (ADR-0009 & ADR-0038).
 * Returns an empty diff for non-git directories, and marks `{ unavailable: true }` on timeout or git failure without throwing.
 */
export async function captureWorktreeDiff(
  cwd: string,
  options: CaptureWorktreeDiffOptions = {},
): Promise<CapturedWorktreeDiff> {
  const timeoutMs = options.timeoutMs ?? DEFAULT_TIMEOUT_MS;
  const maxFileDiffBytes = options.maxFileDiffBytes ?? DEFAULT_MAX_FILE_DIFF_BYTES;
  const maxFiles = options.maxFiles ?? DEFAULT_MAX_FILES;
  const git = options.git ?? createReadOnlyGitRunner({ timeoutMs, maxBuffer: MAX_BUFFER_BYTES });
  const runOptions: ReadOnlyGitRunOptions = {
    ...(options.timeoutMs !== undefined && { timeoutMs: options.timeoutMs }),
    maxBuffer: MAX_BUFFER_BYTES,
    ...(options.signal !== undefined && { signal: options.signal }),
  };

  const inside = await git.run(["rev-parse", "--is-inside-work-tree"], cwd, runOptions);
  if (!inside.ok) {
    if (inside.reason === "failed" && /not a git repository/i.test(inside.stderr)) {
      return EMPTY_DIFF;
    }
    return unavailableDiff(toUnavailableReason(inside));
  }
  if (inside.stdout.trim() !== "true") {
    return EMPTY_DIFF;
  }

  const headCheck = await git.run(["rev-parse", "--verify", "HEAD"], cwd, runOptions);
  if (!headCheck.ok && (headCheck.reason === "timeout" || headCheck.reason === "aborted")) {
    return unavailableDiff(headCheck.reason);
  }
  const baseArgs = headCheck.ok ? ["HEAD"] : [];

  const numstatResult = await git.run(
    ["diff", "--no-ext-diff", "--no-textconv", "--numstat", ...baseArgs],
    cwd,
    runOptions,
  );
  if (!numstatResult.ok) return unavailableDiff(toUnavailableReason(numstatResult));

  const nameStatusResult = await git.run(
    ["diff", "--no-ext-diff", "--no-textconv", "--name-status", ...baseArgs],
    cwd,
    runOptions,
  );
  if (!nameStatusResult.ok) return unavailableDiff(toUnavailableReason(nameStatusResult));

  const untrackedResult = await git.run(
    ["ls-files", "--others", "--exclude-standard"],
    cwd,
    runOptions,
  );
  if (!untrackedResult.ok) return unavailableDiff(toUnavailableReason(untrackedResult));

  const statusMap = parseNameStatus(nameStatusResult.stdout);
  const trackedEntries: Array<{
    readonly path: string;
    readonly add: number;
    readonly del: number;
    readonly binary: boolean;
  }> = [];

  for (const line of numstatResult.stdout.split("\n")) {
    if (!line.trim()) continue;
    const parts = line.split("\t");
    if (parts.length < 3) continue;
    const rawAdd = parts[0] ?? "0";
    const rawDel = parts[1] ?? "0";
    const path = parts.slice(2).join("\t");
    const binary = rawAdd === "-" || rawDel === "-";
    trackedEntries.push({
      path,
      add: binary ? 0 : Math.max(0, Number.parseInt(rawAdd, 10) || 0),
      del: binary ? 0 : Math.max(0, Number.parseInt(rawDel, 10) || 0),
      binary,
    });
  }

  const untrackedPaths = untrackedResult.stdout
    .split("\n")
    .map((line) => line.trim())
    .filter((line) => line.length > 0);

  const totalFiles = trackedEntries.length + untrackedPaths.length;
  let additions = 0;
  let deletions = 0;
  const files: BotProofFileChange[] = [];

  for (const entry of trackedEntries) {
    additions += entry.add;
    deletions += entry.del;
    if (files.length >= maxFiles) continue;

    if (entry.binary) {
      files.push({
        path: entry.path,
        status: "binary",
        add: 0,
        del: 0,
        binary: true,
      });
      continue;
    }

    const patchResult = await git.run(
      ["diff", "--no-ext-diff", "--no-textconv", ...baseArgs, "--", entry.path],
      cwd,
      runOptions,
    );
    if (!patchResult.ok) {
      return unavailableDiff(toUnavailableReason(patchResult));
    }
    const patch = patchResult.stdout;
    if (Buffer.byteLength(patch, "utf8") > maxFileDiffBytes) {
      files.push({
        path: entry.path,
        status: "oversized",
        add: entry.add,
        del: entry.del,
        oversized: true,
      });
      continue;
    }

    files.push({
      path: entry.path,
      status: statusMap.get(entry.path) ?? "modified",
      add: entry.add,
      del: entry.del,
      ...(patch.length > 0 && { diff: patch }),
    });
  }

  for (const relPath of untrackedPaths) {
    let buf: Buffer;
    try {
      buf = await readFile(join(cwd, relPath));
    } catch {
      continue;
    }

    if (isBinaryBuffer(buf)) {
      if (files.length < maxFiles) {
        files.push({ path: relPath, status: "binary", add: 0, del: 0, binary: true });
      }
      continue;
    }

    const text = buf.toString("utf8");
    const lineCount = countLines(text);
    additions += lineCount;
    if (files.length >= maxFiles) continue;

    if (buf.byteLength > maxFileDiffBytes) {
      files.push({
        path: relPath,
        status: "oversized",
        add: lineCount,
        del: 0,
        oversized: true,
      });
      continue;
    }

    files.push({
      path: relPath,
      status: "added",
      add: lineCount,
      del: 0,
      diff: buildAddedUnifiedDiff(relPath, text),
    });
  }

  return { additions, deletions, files, totalFiles };
}

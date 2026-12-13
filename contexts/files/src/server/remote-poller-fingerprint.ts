import { createHash } from "node:crypto";

import { CoreRpcError, type CoreMachineTarget } from "@sigo/environment/server";

import {
  FILES_TEXT_MAX_LINES,
  type FilesChangeEntry,
  type FilesChangesSnapshot,
} from "../contract.ts";
import type { ManagedFilesRoot } from "./files-reader.ts";
import { isMachineUnavailableError } from "./machine-worktree-source.ts";

// Remote file fingerprints and change snapshot comparison (ADR-0038, SIGO-427).

function joinRemotePath(rootPath: string, relativePath: string): string {
  const trimmed = rootPath.replace(/[\\/]+$/, "");
  return trimmed.length === 0 ? `/${relativePath}` : `${trimmed}/${relativePath}`;
}

function sha256Hex(value: string | Uint8Array): string {
  return createHash("sha256").update(value).digest("hex");
}

export function changeEntriesEqual(left: FilesChangeEntry, right: FilesChangeEntry): boolean {
  return (
    left.path === right.path &&
    left.status === right.status &&
    Boolean(left.untracked) === Boolean(right.untracked) &&
    Boolean(left.binary) === Boolean(right.binary) &&
    left.added === right.added &&
    left.removed === right.removed
  );
}

export function snapshotsEqual(
  left: FilesChangesSnapshot | undefined,
  right: FilesChangesSnapshot,
): boolean {
  if (!left) return false;
  if (
    left.root !== right.root ||
    left.isGitRepo !== right.isGitRepo ||
    left.unavailable !== right.unavailable ||
    left.unavailableReason !== right.unavailableReason ||
    Boolean(left.truncated) !== Boolean(right.truncated) ||
    left.summary.fileCount !== right.summary.fileCount ||
    left.summary.added !== right.summary.added ||
    left.summary.removed !== right.summary.removed ||
    left.entries.length !== right.entries.length
  ) {
    return false;
  }
  for (let i = 0; i < left.entries.length; i += 1) {
    const a = left.entries[i];
    const b = right.entries[i];
    if (!a || !b || !changeEntriesEqual(a, b)) return false;
  }
  return true;
}

export function buildUnavailableSnapshot(
  rootHandle: string,
  previous: FilesChangesSnapshot | undefined,
  reason: "timeout" | "failed",
): FilesChangesSnapshot {
  if (previous) {
    return {
      root: rootHandle,
      isGitRepo: previous.isGitRepo,
      entries: previous.entries,
      summary: previous.summary,
      ...(previous.truncated ? { truncated: true } : {}),
      unavailable: true,
      unavailableReason: reason,
    };
  }
  return {
    root: rootHandle,
    isGitRepo: true,
    entries: [],
    summary: { fileCount: 0, added: 0, removed: 0 },
    unavailable: true,
    unavailableReason: reason,
  };
}

export async function fingerprintRemoteFile(
  machine: CoreMachineTarget,
  root: ManagedFilesRoot,
  relPath: string,
  signal: AbortSignal,
): Promise<string | undefined> {
  const absPath = joinRemotePath(root.resolved.rootPath, relPath);
  if (!machine.readFile) return undefined;
  try {
    const textResult = await machine.readFile(
      { path: absPath, offset: 1, limit: FILES_TEXT_MAX_LINES },
      signal,
    );
    return `text:${textResult.lines}:${sha256Hex(textResult.text)}`;
  } catch (error) {
    if (signal.aborted || isMachineUnavailableError(error)) {
      return undefined;
    }
    if (error instanceof CoreRpcError) {
      if (error.kind === "not_found") return "missing";
      if (error.kind === "not_text") {
        if (root.resolved.platform === "windows") {
          return "binary:windows";
        }
        try {
          const catRes = await machine.exec(
            { argv: ["cat", absPath], cwd: root.resolved.rootPath, timeoutSeconds: 5 },
            signal,
          );
          if (signal.aborted || catRes.timedOut) return undefined;
          if (catRes.code !== 0) {
            return /no such file|not found|enoent/i.test(catRes.stderr.toString("utf8"))
              ? "missing"
              : undefined;
          }
          return `bin:${catRes.truncated ? "trunc" : catRes.stdout.byteLength}:${sha256Hex(catRes.stdout)}`;
        } catch {
          return undefined;
        }
      }
    }
    return undefined;
  }
}

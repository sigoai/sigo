import { opendir, realpath } from "node:fs/promises";
import { resolve, sep } from "node:path";

import type { ReadOnlyGitRunner } from "@sigo/environment/server";

import { validateRelativePath, type FilesSearchEntryKind } from "../contract.ts";
import type { FilesWatchNotification } from "./local-worktree-watcher.ts";
import { FilesServiceError } from "./worktree-source.ts";

// Per-root path index builders for Git repos and bounded non-repo walks (ADR-0038, SIGO-425).

/** 64 MiB stdout buffer so `git ls-files -z` scales smoothly past 100,000+ tracked paths. */
const GIT_LS_FILES_MAX_BUFFER_BYTES = 64 * 1024 * 1024;
/** Check AbortSignal every N scanned entries for fast cancellation without loop overhead. */
const SCAN_ABORT_CHECK_STRIDE = 4_096;

export interface IndexedPathEntry {
  readonly path: string;
  readonly lowerPath: string;
  readonly baseStart: number;
  readonly kind: FilesSearchEntryKind;
}

export interface RootPathIndex {
  readonly entries: readonly IndexedPathEntry[];
  readonly indexTruncated: boolean;
}

function isInsideRoot(rootRealPath: string, candidatePath: string): boolean {
  if (candidatePath === rootRealPath) return true;
  const prefix = rootRealPath.endsWith(sep) ? rootRealPath : `${rootRealPath}${sep}`;
  return candidatePath.startsWith(prefix);
}

function toIndexedEntry(relPath: string, kind: FilesSearchEntryKind): IndexedPathEntry {
  const slash = relPath.lastIndexOf("/");
  return {
    path: relPath,
    lowerPath: relPath.toLowerCase(),
    baseStart: slash >= 0 ? slash + 1 : 0,
    kind,
  };
}

export function shouldInvalidateFromWatch(notice: FilesWatchNotification): boolean {
  if (notice.gitMetaChanged || notice.overflow) return true;
  for (const file of notice.files) {
    if (file.kind === "create" || file.kind === "delete") return true;
    if (file.path === ".gitignore" || file.path.endsWith("/.gitignore")) return true;
  }
  return false;
}

export async function buildGitPathIndex(
  git: ReadOnlyGitRunner,
  rootPath: string,
  deadlineMs: number,
  signal: AbortSignal,
): Promise<RootPathIndex> {
  if (signal.aborted) {
    throw new FilesServiceError("cancelled", "Operation cancelled.");
  }
  const result = await git.run(
    ["--no-optional-locks", "ls-files", "-z", "--cached", "--others", "--exclude-standard"],
    rootPath,
    {
      signal,
      timeoutMs: deadlineMs,
      maxBuffer: GIT_LS_FILES_MAX_BUFFER_BYTES,
    },
  );
  if (!result.ok) {
    if (result.reason === "aborted") {
      throw new FilesServiceError("cancelled", "Operation cancelled.");
    }
    if (result.reason === "timeout") {
      throw new FilesServiceError("timeout", "Search index timed out.");
    }
    throw new FilesServiceError("unavailable", "Could not index repository files.");
  }

  const seen = new Set<string>();
  const entries: IndexedPathEntry[] = [];
  const raw = result.stdout;
  let start = 0;
  let count = 0;

  while (start < raw.length) {
    if ((count & (SCAN_ABORT_CHECK_STRIDE - 1)) === 0 && signal.aborted) {
      throw new FilesServiceError("cancelled", "Operation cancelled.");
    }
    count += 1;
    const nul = raw.indexOf("\0", start);
    const end = nul >= 0 ? nul : raw.length;
    const item = raw.slice(start, end);
    start = nul >= 0 ? nul + 1 : raw.length;
    if (item.length === 0) continue;
    const checked = validateRelativePath(item);
    if (!checked.ok || checked.path.length === 0 || seen.has(checked.path)) continue;
    seen.add(checked.path);
    entries.push(toIndexedEntry(checked.path, "file"));
  }

  return { entries, indexTruncated: false };
}

export async function buildNonRepoPathIndex(
  rootPath: string,
  maxFiles: number,
  maxDepth: number,
  signal: AbortSignal,
): Promise<RootPathIndex> {
  if (signal.aborted) {
    throw new FilesServiceError("cancelled", "Operation cancelled.");
  }

  let rootReal: string;
  try {
    rootReal = await realpath(rootPath);
  } catch {
    throw new FilesServiceError("unavailable", "Could not inspect Files root.");
  }

  const entries: IndexedPathEntry[] = [];
  let indexTruncated = false;

  interface QueueItem {
    readonly absDir: string;
    readonly relDir: string;
    readonly depth: number;
  }

  const queue: QueueItem[] = [{ absDir: rootReal, relDir: "", depth: 0 }];
  let cursor = 0;

  while (cursor < queue.length) {
    if (signal.aborted) {
      throw new FilesServiceError("cancelled", "Operation cancelled.");
    }
    const current = queue[cursor];
    cursor += 1;
    if (!current) break;

    let dir: Awaited<ReturnType<typeof opendir>>;
    try {
      dir = await opendir(current.absDir);
    } catch {
      continue;
    }

    const childDirs: QueueItem[] = [];
    const childFiles: IndexedPathEntry[] = [];

    try {
      for await (const dirent of dir) {
        if (signal.aborted) {
          throw new FilesServiceError("cancelled", "Operation cancelled.");
        }
        if (dirent.name === ".git") continue;
        const relPath = current.relDir === "" ? dirent.name : `${current.relDir}/${dirent.name}`;
        const checked = validateRelativePath(relPath);
        if (!checked.ok || checked.path.length === 0) continue;

        if (dirent.isSymbolicLink()) {
          // List symlinks without recursing into symlinked directories (prevents escape & cycles).
          childFiles.push(toIndexedEntry(checked.path, "symlink"));
        } else if (dirent.isDirectory()) {
          if (current.depth + 1 < maxDepth) {
            const absChild = resolve(current.absDir, dirent.name);
            if (isInsideRoot(rootReal, absChild)) {
              childDirs.push({
                absDir: absChild,
                relDir: checked.path,
                depth: current.depth + 1,
              });
            }
          }
        } else {
          childFiles.push(toIndexedEntry(checked.path, "file"));
        }
      }
    } finally {
      await dir.close().catch(() => undefined);
    }

    childFiles.sort((left, right) =>
      left.path < right.path ? -1 : left.path > right.path ? 1 : 0,
    );
    for (const fileEntry of childFiles) {
      if (entries.length >= maxFiles) {
        indexTruncated = true;
        break;
      }
      entries.push(fileEntry);
    }
    if (indexTruncated) break;

    childDirs.sort((left, right) =>
      left.relDir < right.relDir ? -1 : left.relDir > right.relDir ? 1 : 0,
    );
    for (const sub of childDirs) {
      queue.push(sub);
    }
  }

  return { entries, indexTruncated };
}

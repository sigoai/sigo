import { lstat, opendir, realpath, stat } from "node:fs/promises";
import { basename, resolve, sep } from "node:path";

import { createReadOnlyGitRunner, type ReadOnlyGitRunner } from "@sigo/environment/server";

import { validateRelativePath, type FilesDirEntry, type FilesEntryKind } from "../contract.ts";
import { readLocalFile } from "./file-classification.ts";
import { computeLocalFileDiff } from "./git-diff.ts";
import {
  FilesServiceError,
  type ResolvedWorktreeRoot,
  type WorktreeListOptions,
  type WorktreeListResult,
  type WorktreeSource,
} from "./worktree-source.ts";

// Local filesystem + hardened Git implementation of `WorktreeSource` (ADR-0038, SIGO-420).

export interface LocalWorktreeSourceOptions {
  readonly gitRunner?: ReadOnlyGitRunner | undefined;
}

interface RawDirEntry {
  readonly name: string;
  readonly relPath: string;
  readonly kind: FilesEntryKind;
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

function compareEntries(left: RawDirEntry, right: RawDirEntry): number {
  const leftDir = left.kind === "dir" ? 0 : 1;
  const rightDir = right.kind === "dir" ? 0 : 1;
  if (leftDir !== rightDir) return leftDir - rightDir;
  const cmp = left.name.toLowerCase().localeCompare(right.name.toLowerCase(), "en");
  if (cmp !== 0) return cmp;
  return left.name < right.name ? -1 : left.name > right.name ? 1 : 0;
}

function mapFsError(error: unknown, fallbackMessage: string): FilesServiceError {
  if (error instanceof FilesServiceError) return error;
  if (error && typeof error === "object" && "code" in error) {
    const code = (error as { code?: unknown }).code;
    if (code === "ENOENT") return new FilesServiceError("not_found", "Path not found.");
    if (code === "ENOTDIR")
      return new FilesServiceError("not_directory", "Path is not a directory.");
    if (code === "EACCES" || code === "EPERM") {
      return new FilesServiceError("unavailable", "Permission denied.");
    }
  }
  return new FilesServiceError("internal_error", fallbackMessage);
}

async function resolveIgnoredSet(
  git: ReadOnlyGitRunner,
  rootPath: string,
  relPaths: readonly string[],
  signal: AbortSignal,
): Promise<ReadonlySet<string>> {
  if (relPaths.length === 0) return new Set();
  const stdin = `${relPaths.join("\0")}\0`;
  const result = await git.run(["check-ignore", "-z", "--stdin"], rootPath, { stdin, signal });
  if (result.ok) {
    return new Set(result.stdout.split("\0").filter((item) => item.length > 0));
  }
  if (result.reason === "aborted") {
    throw new FilesServiceError("cancelled", "Operation cancelled.");
  }
  if (result.reason === "timeout") {
    throw new FilesServiceError("timeout", "Git check-ignore timed out.");
  }
  // Exit code 1 means none of the provided paths are ignored.
  return new Set();
}

/**
 * Follow a single-child real-directory chain starting at `firstName` under `parentRelPath` up to `maxDepth`.
 * Never traverses symlinks, `.git`, or targets whose `realpath` escapes `rootRealPath`.
 */
async function compactSingleChildChain(
  rootRealPath: string,
  parentRelPath: string,
  firstName: string,
  maxDepth: number,
  signal: AbortSignal,
): Promise<{ readonly name: string; readonly path: string; readonly chain?: readonly string[] }> {
  const segments: string[] = [firstName];
  let currentRel = parentRelPath === "" ? firstName : `${parentRelPath}/${firstName}`;

  while (segments.length < maxDepth) {
    checkAborted(signal);
    const currentAbs = resolve(rootRealPath, currentRel);
    let currentReal: string;
    try {
      currentReal = await realpath(currentAbs);
    } catch {
      break;
    }
    if (!isInsideRoot(rootRealPath, currentReal)) break;

    let soleChild: { readonly name: string; readonly isRealDir: boolean } | undefined;
    let multiple = false;
    try {
      const dir = await opendir(currentReal);
      try {
        for await (const dirent of dir) {
          checkAborted(signal);
          if (dirent.name === ".git") continue;
          if (soleChild) {
            multiple = true;
            break;
          }
          soleChild = {
            name: dirent.name,
            isRealDir: dirent.isDirectory() && !dirent.isSymbolicLink(),
          };
        }
      } finally {
        await dir.close().catch(() => undefined);
      }
    } catch {
      break;
    }

    if (multiple || !soleChild || !soleChild.isRealDir) break;
    const nextRel = `${currentRel}/${soleChild.name}`;
    const nextAbs = resolve(rootRealPath, nextRel);
    let nextReal: string;
    try {
      nextReal = await realpath(nextAbs);
    } catch {
      break;
    }
    if (!isInsideRoot(rootRealPath, nextReal)) break;

    segments.push(soleChild.name);
    currentRel = nextRel;
  }

  return segments.length > 1
    ? { name: segments.join("/"), path: currentRel, chain: segments }
    : { name: firstName, path: currentRel };
}

/** Create a `WorktreeSource` reading local directories via Node `fs` and hardened Git. */
export function createLocalWorktreeSource(
  options: LocalWorktreeSourceOptions = {},
): WorktreeSource {
  const git = options.gitRunner ?? createReadOnlyGitRunner();

  return {
    async resolveRoot(cwd, signal): Promise<ResolvedWorktreeRoot> {
      checkAborted(signal);
      let realCwd: string;
      try {
        realCwd = await realpath(cwd);
        const info = await stat(realCwd);
        if (!info.isDirectory()) {
          throw new FilesServiceError("not_directory", "Working directory is not a directory.");
        }
      } catch (error) {
        throw mapFsError(error, "Failed to inspect terminal working directory.");
      }

      const topLevel = await git.run(["rev-parse", "--show-toplevel"], realCwd, { signal });
      if (topLevel.ok) {
        const trimmed = topLevel.stdout.trim();
        if (trimmed.length > 0) {
          let rootReal: string;
          try {
            rootReal = await realpath(trimmed);
          } catch (error) {
            throw mapFsError(error, "Failed to resolve Git repository root.");
          }
          const branchResult = await git.run(
            ["symbolic-ref", "--quiet", "--short", "HEAD"],
            rootReal,
            {
              signal,
            },
          );
          if (!branchResult.ok && branchResult.reason === "aborted") {
            throw new FilesServiceError("cancelled", "Operation cancelled.");
          }
          const branch =
            branchResult.ok && branchResult.stdout.trim().length > 0
              ? branchResult.stdout.trim()
              : null;
          return {
            rootPath: rootReal,
            name: basename(rootReal) || rootReal,
            kind: "git",
            branch,
            isRemoteMachine: false,
          };
        }
      } else if (topLevel.reason === "aborted") {
        throw new FilesServiceError("cancelled", "Operation cancelled.");
      } else if (topLevel.reason === "timeout") {
        throw new FilesServiceError("timeout", "Git root resolution timed out.");
      }

      return {
        rootPath: realCwd,
        name: basename(realCwd) || realCwd,
        kind: "directory",
        branch: null,
        isRemoteMachine: false,
      };
    },

    async listDir(
      root,
      relativePath,
      listOptions: WorktreeListOptions,
    ): Promise<WorktreeListResult> {
      const { maxEntries, maxChainDepth, signal } = listOptions;
      checkAborted(signal);
      const checked = validateRelativePath(relativePath);
      if (!checked.ok) {
        throw new FilesServiceError("invalid_path", checked.reason);
      }

      const candidate = checked.path === "" ? root.rootPath : resolve(root.rootPath, checked.path);
      if (!isInsideRoot(root.rootPath, candidate)) {
        throw new FilesServiceError("outside_root", "Target path escapes the Files root.");
      }

      let realTarget: string;
      try {
        await lstat(candidate);
        realTarget = await realpath(candidate);
      } catch (error) {
        throw mapFsError(error, "Failed to inspect target directory.");
      }
      if (!isInsideRoot(root.rootPath, realTarget)) {
        throw new FilesServiceError("outside_root", "Target realpath escapes the Files root.");
      }

      try {
        const info = await stat(realTarget);
        if (!info.isDirectory()) {
          throw new FilesServiceError("not_directory", "Target path is not a directory.");
        }
      } catch (error) {
        throw mapFsError(error, "Failed to stat target directory.");
      }

      const raw: RawDirEntry[] = [];
      let truncated = false;
      try {
        const dir = await opendir(realTarget);
        try {
          for await (const dirent of dir) {
            checkAborted(signal);
            if (dirent.name === ".git") continue;
            const kind: FilesEntryKind = dirent.isSymbolicLink()
              ? "symlink"
              : dirent.isDirectory()
                ? "dir"
                : "file";
            const relPath = checked.path === "" ? dirent.name : `${checked.path}/${dirent.name}`;
            raw.push({ name: dirent.name, relPath, kind });
            if (raw.length > maxEntries) {
              truncated = true;
              break;
            }
          }
        } finally {
          await dir.close().catch(() => undefined);
        }
      } catch (error) {
        throw mapFsError(error, "Failed to read directory contents.");
      }

      const bounded = truncated ? raw.slice(0, maxEntries) : raw;
      bounded.sort(compareEntries);

      const ignored =
        root.kind === "git"
          ? await resolveIgnoredSet(
              git,
              root.rootPath,
              bounded.map((entry) => entry.relPath),
              signal,
            )
          : new Set<string>();

      const entries: FilesDirEntry[] = [];
      for (const item of bounded) {
        checkAborted(signal);
        const isIgnored = ignored.has(item.relPath);
        if (item.kind === "dir" && !isIgnored && maxChainDepth > 1) {
          const compacted = await compactSingleChildChain(
            root.rootPath,
            checked.path,
            item.name,
            maxChainDepth,
            signal,
          );
          entries.push({
            name: compacted.name,
            path: compacted.path,
            kind: "dir",
            ...(compacted.chain && { chain: compacted.chain }),
          });
        } else {
          entries.push({
            name: item.name,
            path: item.relPath,
            kind: item.kind,
            ...(isIgnored && { ignored: true }),
          });
        }
      }

      return { entries, truncated };
    },

    readFile(root, relativePath, readOptions) {
      return readLocalFile(root, relativePath, readOptions);
    },

    readDiff(root, relativePath, diffOptions) {
      return computeLocalFileDiff(root, relativePath, diffOptions, git);
    },
  };
}

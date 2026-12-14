import { relative } from "node:path";

import type { ReadOnlyGitRunner } from "@sigo/environment/server";

import { validateRelativePath, type FilesWatchEventKind } from "../contract.ts";
import { FilesServiceError } from "./worktree-source.ts";

// Raw watcher event classification, ignore resolution, and branch reads (ADR-0038, SIGO-423).

export const GLOB_META_RE: RegExp = /[*?[\]{}()!]/;

export function toPosixRelative(rootPath: string, absolutePath: string): string | undefined {
  const rel = relative(rootPath, absolutePath);
  if (rel.length === 0 || rel === ".") return undefined;
  const posix = rel.replaceAll("\\", "/");
  if (posix.startsWith("../") || posix === ".." || posix.startsWith("/")) return undefined;
  const checked = validateRelativePath(posix);
  return checked.ok ? checked.path : undefined;
}

export function isInsideIgnoredDir(relPath: string, ignoredDirs: ReadonlySet<string>): boolean {
  for (const dir of ignoredDirs) {
    if (relPath === dir || relPath.startsWith(`${dir}/`)) return true;
  }
  return false;
}

export function classifyGitPath(relPath: string): "head" | "meta" | "ignore" {
  if (
    relPath === ".git" ||
    relPath === ".git/objects" ||
    relPath.startsWith(".git/objects/") ||
    relPath === ".git/logs" ||
    relPath.startsWith(".git/logs/") ||
    relPath.endsWith(".lock")
  ) {
    return "ignore";
  }
  if (relPath === ".git/HEAD") return "head";
  if (
    relPath === ".git/index" ||
    relPath === ".git/packed-refs" ||
    relPath.startsWith(".git/refs/") ||
    relPath === ".git/MERGE_HEAD" ||
    relPath === ".git/REBASE_HEAD" ||
    relPath === ".git/CHERRY_PICK_HEAD" ||
    relPath === ".git/ORIG_HEAD"
  ) {
    return "meta";
  }
  return "ignore";
}

export function mergeEventKind(
  previous: FilesWatchEventKind | undefined,
  next: FilesWatchEventKind,
): FilesWatchEventKind {
  if (!previous) return next;
  if (previous === "create" && next === "update") return "create";
  if (previous === "delete" && next === "create") return "update";
  return next;
}

export async function resolveIgnoredDirectories(
  git: ReadOnlyGitRunner,
  rootPath: string,
  signal: AbortSignal,
): Promise<readonly string[]> {
  const result = await git.run(
    ["ls-files", "-z", "--others", "--ignored", "--exclude-standard", "--directory"],
    rootPath,
    { signal },
  );
  if (!result.ok) {
    if (result.reason === "aborted") {
      throw new FilesServiceError("cancelled", "Operation cancelled.");
    }
    // Non-fatal fallback: continue watching with `.git/objects` and `.git/logs` ignored.
    return [];
  }
  const dirs: string[] = [];
  for (const rawEntry of result.stdout.split("\0")) {
    if (!rawEntry.endsWith("/")) continue;
    const trimmed = rawEntry.slice(0, -1);
    const checked = validateRelativePath(trimmed);
    if (checked.ok && checked.path.length > 0) {
      dirs.push(checked.path);
    }
  }
  return dirs;
}

export async function readCurrentBranch(
  git: ReadOnlyGitRunner,
  rootPath: string,
): Promise<string | null> {
  const result = await git.run(["symbolic-ref", "--quiet", "--short", "HEAD"], rootPath, {
    timeoutMs: 2_000,
  });
  if (result.ok) {
    const branch = result.stdout.trim();
    return branch.length > 0 ? branch : null;
  }
  return null;
}

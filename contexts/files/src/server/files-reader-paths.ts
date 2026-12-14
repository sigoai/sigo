import { realpath } from "node:fs/promises";
import { basename, dirname, posix, relative, sep } from "node:path";

import { validateRelativePath } from "../contract.ts";
import { FilesServiceError } from "./worktree-source.ts";

// Deadline, absolute-path, and root-relative path helpers for the Files reader (ADR-0038).

export async function runWithDeadline<T>(
  callerSignal: AbortSignal,
  deadlineMs: number,
  task: (signal: AbortSignal) => Promise<T>,
): Promise<T> {
  if (callerSignal.aborted) {
    throw new FilesServiceError("cancelled", "Operation cancelled.");
  }
  const deadline = new AbortController();
  let timedOut = false;
  const timer = setTimeout(() => {
    timedOut = true;
    deadline.abort();
  }, deadlineMs);
  const combined = AbortSignal.any([callerSignal, deadline.signal]);
  try {
    return await task(combined);
  } catch (error) {
    if (timedOut) {
      throw new FilesServiceError("timeout", "Operation timed out.");
    }
    if (callerSignal.aborted) {
      throw new FilesServiceError("cancelled", "Operation cancelled.");
    }
    if (error instanceof FilesServiceError) throw error;
    throw new FilesServiceError("internal_error", "Unexpected server error.");
  } finally {
    clearTimeout(timer);
  }
}

export function isValidAbsolutePath(value: string): boolean {
  if (value.length === 0 || value.length > 4096) return false;
  for (let i = 0; i < value.length; i += 1) {
    const code = value.charCodeAt(i);
    if (code <= 0x1f || code === 0x7f) return false;
  }
  return value.startsWith("/") || /^[A-Za-z]:[\\/]/.test(value) || value.startsWith("\\\\");
}

export function splitParentDir(
  filePath: string,
  isRemoteMachine: boolean,
): { readonly parentDir: string; readonly fileName: string } {
  if (isRemoteMachine) {
    const normalized = filePath.replace(/\\/g, "/");
    return { parentDir: posix.dirname(normalized), fileName: posix.basename(normalized) };
  }
  return { parentDir: dirname(filePath), fileName: basename(filePath) };
}

export function toPosixRelative(rootPath: string, filePath: string): string | undefined {
  const rel = relative(rootPath, filePath);
  if (!rel || rel === "." || rel.startsWith("..") || rel.includes("\0")) return undefined;
  const normalized = sep === "/" ? rel : rel.split(sep).join("/");
  const checked = validateRelativePath(normalized);
  return checked.ok && checked.path !== "" ? checked.path : undefined;
}

export function remotePosixRelative(rootPath: string, filePath: string): string | undefined {
  const normalizedRoot = rootPath.replace(/\\/g, "/").replace(/\/+$/, "");
  const normalizedFile = filePath.replace(/\\/g, "/");
  const rel = posix.relative(normalizedRoot, normalizedFile);
  if (!rel || rel === "." || rel.startsWith("..")) return undefined;
  const checked = validateRelativePath(rel);
  return checked.ok && checked.path !== "" ? checked.path : undefined;
}

export async function resolveLocalCanonicalFilePath(
  filePath: string,
  parentDir: string,
): Promise<string | undefined> {
  try {
    return await realpath(filePath);
  } catch {
    // File may have been deleted while pinned in layout: resolve its parent directory instead.
    try {
      const realParent = await realpath(parentDir);
      const name = basename(filePath);
      return name ? `${realParent}${sep}${name}` : undefined;
    } catch {
      return undefined;
    }
  }
}

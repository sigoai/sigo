import { posix } from "node:path";

import type { CoreMachineTarget } from "@sigo/environment/server";

import { checkAborted, isMachineUnavailableError } from "./machine-git-exec.ts";
import { FilesServiceError } from "./worktree-source.ts";

// Remote path normalization and POSIX containment checks (ADR-0038, SIGO-427).

const WINDOWS_DRIVE_RE = /^[A-Za-z]:[\\/]/;

export function isWindowsRemotePath(pathValue: string): boolean {
  return WINDOWS_DRIVE_RE.test(pathValue) || pathValue.startsWith("\\\\");
}

export function normalizeRemoteRoot(rootPath: string): string {
  const trimmed = rootPath.trim();
  if (trimmed === "/" || /^[A-Za-z]:[\\/]$/.test(trimmed)) return trimmed;
  return trimmed.replace(/[\\/]+$/, "");
}

export function remoteBaseName(rootPath: string): string {
  const normalized = normalizeRemoteRoot(rootPath).replaceAll("\\", "/");
  const slash = normalized.lastIndexOf("/");
  const base = slash >= 0 ? normalized.slice(slash + 1) : normalized;
  return base.length > 0 ? base : normalized;
}

export function joinRemotePath(rootPath: string, relativePath: string): string {
  const normalizedRoot = normalizeRemoteRoot(rootPath);
  if (normalizedRoot.endsWith("/") || normalizedRoot.endsWith("\\")) {
    return `${normalizedRoot}${relativePath}`;
  }
  return `${normalizedRoot}/${relativePath}`;
}

export function isInsidePosixRoot(rootPath: string, candidatePath: string): boolean {
  const normRoot = posix.normalize(rootPath);
  const normCandidate = posix.normalize(candidatePath);
  if (normCandidate === normRoot) return true;
  const prefix = normRoot.endsWith("/") ? normRoot : `${normRoot}/`;
  return normCandidate.startsWith(prefix);
}

const POSIX_CANONICALIZE_DIR_SH = 'CDPATH= cd -P -- "$1" 2>/dev/null && pwd -P';

// Fail-closed POSIX canonicalization fallback when `realpath` is missing on a remote host:
// exit 2 when the path does not exist so callers report `not_found`; use `python3` when working;
// otherwise refuse symlinks (exit 4) and canonicalize the parent directory via `cd -P`.
const POSIX_CANONICALIZE_FILE_SH =
  'p="$1"; ' +
  'if [ ! -e "$p" ] && [ ! -L "$p" ]; then exit 2; fi; ' +
  'if command -v python3 >/dev/null 2>&1 && out=$(python3 -c "import os,sys; print(os.path.realpath(sys.argv[1]))" "$p" 2>/dev/null) && [ -n "$out" ]; then ' +
  '  printf "%s\\n" "$out"; ' +
  'elif [ -L "$p" ]; then exit 4; ' +
  "else " +
  '  dir=$(CDPATH= cd -P -- "$(dirname -- "$p")" 2>/dev/null && pwd -P) || exit 4; ' +
  '  if [ "$dir" = "/" ]; then printf "/%s\\n" "$(basename -- "$p")"; ' +
  '  else printf "%s/%s\\n" "$dir" "$(basename -- "$p")"; fi; ' +
  "fi";

export async function canonicalizeRemotePosixRoot(
  machine: CoreMachineTarget,
  rawRootPath: string,
  timeoutSeconds: number,
  signal: AbortSignal,
): Promise<string> {
  checkAborted(signal);
  try {
    const result = await machine.exec(
      { argv: ["realpath", rawRootPath], cwd: rawRootPath, timeoutSeconds },
      signal,
    );
    checkAborted(signal);
    if (result.code === 0 && !result.timedOut && !result.truncated) {
      const resolved = result.stdout.toString("utf8").trim();
      if (resolved.startsWith("/")) return normalizeRemoteRoot(resolved);
    }
  } catch (error) {
    checkAborted(signal);
    if (isMachineUnavailableError(error)) {
      throw new FilesServiceError("unavailable", "Remote machine is disconnected.");
    }
    // `realpath` binary may be unavailable on minimal POSIX hosts; try `cd -P` fallback below.
  }

  try {
    const fallback = await machine.exec(
      {
        argv: ["/bin/sh", "-c", POSIX_CANONICALIZE_DIR_SH, "sigo-canon", rawRootPath],
        cwd: rawRootPath,
        timeoutSeconds,
      },
      signal,
    );
    checkAborted(signal);
    if (fallback.code === 0 && !fallback.timedOut && !fallback.truncated) {
      const resolved = fallback.stdout.toString("utf8").trim();
      if (resolved.startsWith("/")) return normalizeRemoteRoot(resolved);
    }
  } catch (error) {
    checkAborted(signal);
    if (isMachineUnavailableError(error)) {
      throw new FilesServiceError("unavailable", "Remote machine is disconnected.");
    }
    // Fall back to git's reported root path if shell canonicalization is unavailable.
  }
  return rawRootPath;
}

export async function verifyPosixPathInsideRoot(
  machine: CoreMachineTarget,
  rootPath: string,
  absPath: string,
  timeoutSeconds: number,
  signal: AbortSignal,
): Promise<void> {
  checkAborted(signal);
  try {
    const result = await machine.exec(
      { argv: ["realpath", absPath], cwd: rootPath, timeoutSeconds },
      signal,
    );
    checkAborted(signal);
    if (result.code === 0 && !result.timedOut && !result.truncated) {
      const resolvedTarget = result.stdout.toString("utf8").trim();
      if (resolvedTarget.length === 0 || !isInsidePosixRoot(rootPath, resolvedTarget)) {
        throw new FilesServiceError("outside_root", "Target realpath escapes the Files root.");
      }
      return;
    }
    const stderr = result.stderr.toString("utf8");
    if (/no such file|not found|enoent/i.test(stderr) && !/command not found/i.test(stderr)) {
      return;
    }
  } catch (error) {
    if (error instanceof FilesServiceError) throw error;
    if (isMachineUnavailableError(error)) {
      throw new FilesServiceError("unavailable", "Remote machine is disconnected.");
    }
    // Fall through to POSIX shell canonicalization if `realpath` binary is missing on the remote host.
  }

  try {
    const fallback = await machine.exec(
      {
        argv: ["/bin/sh", "-c", POSIX_CANONICALIZE_FILE_SH, "sigo-verify", absPath],
        cwd: rootPath,
        timeoutSeconds,
      },
      signal,
    );
    checkAborted(signal);
    if (fallback.code === 2 && !fallback.timedOut) {
      return;
    }
    if (fallback.code === 0 && !fallback.timedOut && !fallback.truncated) {
      const resolvedTarget = fallback.stdout.toString("utf8").trim();
      if (resolvedTarget.startsWith("/") && isInsidePosixRoot(rootPath, resolvedTarget)) {
        return;
      }
    }
  } catch (error) {
    if (error instanceof FilesServiceError) throw error;
    if (isMachineUnavailableError(error)) {
      throw new FilesServiceError("unavailable", "Remote machine is disconnected.");
    }
    // Fail closed below whenever containment cannot be verified on the remote host.
  }

  throw new FilesServiceError("outside_root", "Could not verify remote path containment safely.");
}

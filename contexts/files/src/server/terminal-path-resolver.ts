import { realpath, stat } from "node:fs/promises";
import { homedir, hostname } from "node:os";
import { fileURLToPath } from "node:url";

import type { CoreMachineTarget } from "@sigo/environment/server";

import type { FilesTerminalPathTarget } from "../contract.ts";
import { isMachineUnavailableError } from "./machine-worktree-source.ts";
import { FilesServiceError } from "./worktree-source.ts";

// Environment-side terminal path resolution (ADR-0038, SIGO-429):
// - Local terminals resolve through Node `fs` (`realpath` + `stat`), honoring per-row `directoryUri`.
// - Remote `hc machine` terminals resolve strictly via `machine.exec` on the remote host, NEVER touching local `fs`.
// - Only existing regular files (or symlinks resolving to regular files) are accepted; directories and missing files return undefined.
// - When `target.rawValue` is provided (from a `:line` or `:line:col` token), the literal filename is checked first before falling back to the stripped path.

const CONTROL_CHAR_RE = /\p{Cc}/u;
const FILE_URI_RE = /^file:\/\/([^/]*)(\/(?!\/).*)$/i;
const DIR_URI_RE = /^(file|kitty-shell-cwd):\/\/([^/]*)(\/(?!\/).*)$/i;

// Constant POSIX shell script with zero user-input interpolation:
// $1 = stripped path (or home-relative tail when $3 = "1")
// $2 = optional lowercase hostname to match (exact FQDN match, or dotless short host matching `${actual%%.*}`)
// $3 = "1" to expand $HOME
// $4 = optional literal path candidate (checked before $1 so literal `:digits` filenames win)
const REMOTE_RESOLVE_SH =
  'p="$1"; h="$2"; lit="$4"; ' +
  'if [ "$3" = "1" ]; then ' +
  '  [ -n "$HOME" ] || exit 2; ' +
  '  p="$HOME/$p"; ' +
  '  if [ -n "$lit" ]; then lit="$HOME/$lit"; fi; ' +
  "fi; " +
  'if [ -n "$h" ]; then ' +
  '  actual=$(hostname 2>/dev/null | tr "[:upper:]" "[:lower:]"); ' +
  '  if [ "$actual" != "$h" ]; then ' +
  '    case "$h" in ' +
  "      *.*) exit 3 ;; " +
  '      *) [ "${actual%%.*}" = "$h" ] || exit 3 ;; ' +
  "    esac; " +
  "  fi; " +
  "fi; " +
  'matched="0"; ' +
  'if [ -n "$lit" ] && [ -f "$lit" ]; then p="$lit"; matched="1"; ' +
  'elif [ ! -f "$p" ]; then exit 2; fi; ' +
  'if command -v realpath >/dev/null 2>&1; then out=$(realpath "$p") || exit 2; ' +
  'elif command -v python3 >/dev/null 2>&1 && out=$(python3 -c "import os,sys; print(os.path.realpath(sys.argv[1]))" "$p" 2>/dev/null) && [ -n "$out" ]; then :; ' +
  "else " +
  '  dir=$(CDPATH= cd -P -- "$(dirname -- "$p")" 2>/dev/null && pwd -P) || exit 2; ' +
  '  if [ "$dir" = "/" ]; then out="/$(basename -- "$p")"; else out="$dir/$(basename -- "$p")"; fi; ' +
  "fi; " +
  'printf "%s\\t%s\\n" "$matched" "$out"';

export interface ResolvedTerminalFile {
  readonly path: string;
  /** True when `target.rawValue` matched a literal file on disk instead of stripping `:line` / `:line:col`. */
  readonly matchedLiteral: boolean;
}

interface ParsedCandidate {
  readonly path: string;
  readonly expectedHost: string;
  readonly expandHome: boolean;
}

function hasControlChars(value: string): boolean {
  return value.includes("\0") || CONTROL_CHAR_RE.test(value);
}

function normalizeExpectedHost(rawHost: string): string {
  const lower = rawHost.toLowerCase();
  return lower && lower !== "localhost" ? lower : "";
}

function decodeFileUriPath(rawPath: string, local: boolean): string | undefined {
  if (rawPath.includes("?") || rawPath.includes("#")) return undefined;
  if (local) {
    const url = URL.parse(`file://${rawPath}`);
    if (!url || url.protocol !== "file:" || url.hostname || url.search || url.hash) {
      return undefined;
    }
    try {
      const path = fileURLToPath(url);
      return hasControlChars(path) ? undefined : path;
    } catch {
      // Malformed percent-encoding or invalid local file URI: fall back to unresolved.
      return undefined;
    }
  }
  try {
    const decoded = decodeURIComponent(rawPath);
    if (!decoded.startsWith("/") || hasControlChars(decoded)) return undefined;
    return decoded;
  } catch {
    // Malformed percent-encoding in remote file URI: fall back to unresolved.
    return undefined;
  }
}

function buildCandidate(
  target: FilesTerminalPathTarget,
  local: boolean,
  value = target.value,
): ParsedCandidate | undefined {
  if (hasControlChars(value)) return undefined;
  if (target.kind === "path") {
    if (value.startsWith("/")) {
      return { path: value, expectedHost: "", expandHome: false };
    }
    if (value.startsWith("~/")) {
      const tail = value.slice(2);
      if (tail.length === 0) return undefined;
      return {
        path: local ? homedir() + value.slice(1) : tail,
        expectedHost: "",
        expandHome: !local,
      };
    }
    return undefined;
  }
  if (target.kind === "file-uri") {
    const match = FILE_URI_RE.exec(value);
    const rawHost = match?.[1] ?? "";
    const rawPath = match?.[2];
    if (!rawPath) return undefined;
    const decoded = decodeFileUriPath(rawPath, local);
    if (!decoded) return undefined;
    return { path: decoded, expectedHost: normalizeExpectedHost(rawHost), expandHome: false };
  }
  // Relative target: requires a valid per-row `directoryUri` (never falls back to terminal cwd).
  if (target.kind !== "relative") return undefined;
  if (value.startsWith("/") || value.startsWith("~/")) return undefined;
  const parts = DIR_URI_RE.exec(target.directoryUri);
  const scheme = parts?.[1]?.toLowerCase();
  const rawHost = parts?.[2] ?? "";
  const rawPath = parts?.[3];
  if (!scheme || !rawPath || hasControlChars(rawPath)) return undefined;
  const directory = scheme === "file" ? decodeFileUriPath(rawPath, local) : rawPath;
  if (!directory) return undefined;
  return {
    path: `${directory}/${value}`,
    expectedHost: normalizeExpectedHost(rawHost),
    expandHome: false,
  };
}

function literalValueFor(target: FilesTerminalPathTarget): string | undefined {
  if (target.kind === "file-uri") return undefined;
  if (!target.rawValue || target.rawValue === target.value) return undefined;
  return target.rawValue;
}

function localHostMatches(expectedHost: string): boolean {
  if (!expectedHost) return true;
  const actual = hostname().toLowerCase();
  if (actual === expectedHost) return true;
  return !expectedHost.includes(".") && actual.split(".")[0] === expectedHost;
}

async function resolveLocalCandidate(
  candidate: ParsedCandidate | undefined,
  signal: AbortSignal,
): Promise<string | undefined> {
  if (!candidate || hasControlChars(candidate.path) || !localHostMatches(candidate.expectedHost)) {
    return undefined;
  }
  try {
    // Always follow symlinks and collapse relative `..` through the real filesystem.
    const resolved = await realpath(candidate.path);
    if (signal.aborted) {
      throw new FilesServiceError("cancelled", "Operation cancelled.");
    }
    const info = await stat(resolved);
    if (signal.aborted) {
      throw new FilesServiceError("cancelled", "Operation cancelled.");
    }
    return info.isFile() ? resolved : undefined;
  } catch (error) {
    if (error instanceof FilesServiceError) throw error;
    // Missing, inaccessible, broken symlink, or invalid path: treat as unresolved.
    return undefined;
  }
}

/** Resolve an existing regular file on THIS computer for a local terminal target. */
export async function resolveLocalTerminalPath(
  target: FilesTerminalPathTarget,
  signal: AbortSignal,
): Promise<ResolvedTerminalFile | undefined> {
  if (signal.aborted) {
    throw new FilesServiceError("cancelled", "Operation cancelled.");
  }
  const literalValue = literalValueFor(target);
  if (literalValue) {
    const literalPath = await resolveLocalCandidate(
      buildCandidate(target, true, literalValue),
      signal,
    );
    if (literalPath) {
      return { path: literalPath, matchedLiteral: true };
    }
  }
  const resolvedPath = await resolveLocalCandidate(buildCandidate(target, true), signal);
  return resolvedPath ? { path: resolvedPath, matchedLiteral: false } : undefined;
}

/** Resolve an existing regular file strictly on a remote `hc machine` target (never reads local host fs). */
export async function resolveRemoteTerminalPath(
  machine: CoreMachineTarget,
  cwd: string,
  target: FilesTerminalPathTarget,
  timeoutSeconds: number,
  signal: AbortSignal,
): Promise<ResolvedTerminalFile | undefined> {
  if (signal.aborted) {
    throw new FilesServiceError("cancelled", "Operation cancelled.");
  }
  if (machine.state !== "connected") {
    throw new FilesServiceError("unavailable", "Remote machine is disconnected.");
  }
  const candidate = buildCandidate(target, false);
  if (!candidate) return undefined;
  const literalValue = literalValueFor(target);
  const literalCandidate = literalValue ? buildCandidate(target, false, literalValue) : undefined;

  let result;
  try {
    result = await machine.exec(
      {
        argv: [
          "/bin/sh",
          "-c",
          REMOTE_RESOLVE_SH,
          "sigo-resolve",
          candidate.path,
          candidate.expectedHost,
          candidate.expandHome ? "1" : "0",
          literalCandidate?.path ?? "",
        ],
        cwd,
        timeoutSeconds,
      },
      signal,
    );
  } catch (error) {
    if (signal.aborted) {
      throw new FilesServiceError("cancelled", "Operation cancelled.");
    }
    if (isMachineUnavailableError(error)) {
      throw new FilesServiceError("unavailable", "Remote machine is disconnected.");
    }
    return undefined;
  }

  if (signal.aborted) {
    throw new FilesServiceError("cancelled", "Operation cancelled.");
  }
  if (result.timedOut) {
    throw new FilesServiceError("timeout", "Remote path resolution timed out.");
  }
  if (result.code !== 0 || result.truncated) {
    return undefined;
  }
  const rawOutput = result.stdout.toString("utf8").replace(/[\r\n]+$/, "");
  const tabIndex = rawOutput.indexOf("\t");
  if (tabIndex !== 1) return undefined;
  const matchedFlag = rawOutput[0];
  if (matchedFlag !== "0" && matchedFlag !== "1") return undefined;
  const resolved = rawOutput.slice(2);
  if (resolved.length === 0 || !resolved.startsWith("/") || hasControlChars(resolved)) {
    return undefined;
  }
  return { path: resolved, matchedLiteral: matchedFlag === "1" };
}

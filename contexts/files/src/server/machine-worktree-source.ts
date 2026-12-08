import { posix } from "node:path";

import {
  buildHardenedReadOnlyGitArgs,
  CoreIdentityChangedError,
  CoreRpcError,
  CoreSessionError,
  GIT_HARDENING_ENV,
  type CoreFileReadResult,
  type CoreMachineTarget,
  type ReadOnlyGitResult,
  type ReadOnlyGitRunner,
} from "@sigo/environment/server";

import {
  FILES_CHUNK_BYTES,
  FILES_DIFF_DEADLINE_MS,
  FILES_DIFF_MAX_BYTES,
  FILES_IMAGE_MAX_BYTES,
  FILES_TEXT_MAX_BYTES,
  FILES_TEXT_MAX_LINES,
  isSensitiveFilePath,
  validateRelativePath,
  type FilesDiffStatus,
  type FilesDirEntry,
  type FilesEntryKind,
  type FilesFileReadMeta,
} from "../contract.ts";
import { classifyFileBytes, countTextLines } from "./file-classification.ts";
import { parsePorcelainV2Status } from "./git-changes.ts";
import {
  buildFileDiffMeta,
  parseUnifiedDiff,
  runHardenedFileDiff,
  synthesizeUntrackedDiff,
} from "./git-diff.ts";
import {
  FilesServiceError,
  type ResolvedWorktreeRoot,
  type WorktreeDiffOptions,
  type WorktreeDiffResult,
  type WorktreeListOptions,
  type WorktreeListResult,
  type WorktreeReadFileOptions,
  type WorktreeReadFileResult,
  type WorktreeSource,
} from "./worktree-source.ts";

// Remote `hc machine` implementation of `WorktreeSource` (ADR-0038, ADR-0024, SIGO-427):
// - Directory listings and root resolution run hardened read-only git via `machine.exec`.
// - Non-repository roots on remote machines report `remote_machine_unsupported` ("Not available on remote machines").
// - Text reads use core `file.read` (`on: machine.name`), honoring 512 KiB / 2,000-line truncation.
// - Images on POSIX targets use `machine.exec` with argv `["cat", absPath]` (no shell interpolation);
//   Windows remote machines report image preview unavailable.

const DEFAULT_EXEC_TIMEOUT_SECONDS = 10;
const SNIFF_BYTES = 8 * 1024;
const OVERSIZED_PREVIEW_MAX_BYTES = 2 * 1024 * 1024;
const WINDOWS_DRIVE_RE = /^[A-Za-z]:[\\/]/;
const IMAGE_EXTENSION_RE = /\.(?:png|jpe?g|gif|webp|svg)$/i;

export type MachineTargetResolver = (
  machineId: string,
  signal: AbortSignal,
) => Promise<CoreMachineTarget | undefined>;

export interface MachineWorktreeSourceOptions {
  readonly machineId: string;
  readonly resolveMachine: MachineTargetResolver;
  readonly execTimeoutSeconds?: number | undefined;
}

export interface MachineGitRunnerOptions {
  readonly timeoutSeconds?: number | undefined;
}

interface RawDirEntry {
  readonly name: string;
  readonly relPath: string;
  readonly kind: FilesEntryKind;
}

function checkAborted(signal: AbortSignal): void {
  if (signal.aborted) {
    throw new FilesServiceError("cancelled", "Operation cancelled.");
  }
}

export function isMachineUnavailableError(error: unknown): boolean {
  if (error instanceof CoreIdentityChangedError || error instanceof CoreSessionError) {
    return true;
  }
  if (error instanceof CoreRpcError) {
    return (
      error.kind === "machine_unknown" ||
      error.kind === "unavailable" ||
      error.kind === "needs_update"
    );
  }
  return false;
}

export function isWindowsRemotePath(pathValue: string): boolean {
  return WINDOWS_DRIVE_RE.test(pathValue) || pathValue.startsWith("\\\\");
}

function normalizeRemoteRoot(rootPath: string): string {
  const trimmed = rootPath.trim();
  if (trimmed === "/" || /^[A-Za-z]:[\\/]$/.test(trimmed)) return trimmed;
  return trimmed.replace(/[\\/]+$/, "");
}

function remoteBaseName(rootPath: string): string {
  const normalized = normalizeRemoteRoot(rootPath).replaceAll("\\", "/");
  const slash = normalized.lastIndexOf("/");
  const base = slash >= 0 ? normalized.slice(slash + 1) : normalized;
  return base.length > 0 ? base : normalized;
}

function joinRemotePath(rootPath: string, relativePath: string): string {
  const normalizedRoot = normalizeRemoteRoot(rootPath);
  if (normalizedRoot.endsWith("/") || normalizedRoot.endsWith("\\")) {
    return `${normalizedRoot}${relativePath}`;
  }
  return `${normalizedRoot}/${relativePath}`;
}

function isInsidePosixRoot(rootPath: string, candidatePath: string): boolean {
  const normRoot = posix.normalize(rootPath);
  const normCandidate = posix.normalize(candidatePath);
  if (normCandidate === normRoot) return true;
  const prefix = normRoot.endsWith("/") ? normRoot : `${normRoot}/`;
  return normCandidate.startsWith(prefix);
}

function compareEntries(left: RawDirEntry, right: RawDirEntry): number {
  const leftDir = left.kind === "dir" ? 0 : 1;
  const rightDir = right.kind === "dir" ? 0 : 1;
  if (leftDir !== rightDir) return leftDir - rightDir;
  const cmp = left.name.toLowerCase().localeCompare(right.name.toLowerCase(), "en");
  if (cmp !== 0) return cmp;
  return left.name < right.name ? -1 : left.name > right.name ? 1 : 0;
}

async function* sliceIntoChunks(
  buffer: Uint8Array,
  signal: AbortSignal,
): AsyncIterable<Uint8Array> {
  for (let offset = 0; offset < buffer.byteLength; offset += FILES_CHUNK_BYTES) {
    checkAborted(signal);
    const end = Math.min(offset + FILES_CHUNK_BYTES, buffer.byteLength);
    yield buffer.subarray(offset, end);
  }
}

async function* emptyChunks(): AsyncIterable<Uint8Array> {
  // Intentionally yields zero chunks for binary or 0-byte files.
}

/**
 * Create a `ReadOnlyGitRunner` backed by `CoreMachineTarget.exec` and hardened via `buildHardenedReadOnlyGitArgs`.
 * Shared by `MachineWorktreeSource` and `RemoteFilesPoller`.
 */
export function createMachineGitRunner(
  machine: CoreMachineTarget,
  options: MachineGitRunnerOptions = {},
): ReadOnlyGitRunner {
  const defaultTimeoutSeconds = options.timeoutSeconds ?? DEFAULT_EXEC_TIMEOUT_SECONDS;

  return {
    async run(args, cwd, runOptions = {}): Promise<ReadOnlyGitResult> {
      const built = buildHardenedReadOnlyGitArgs(args);
      if (!built.ok) {
        return { ok: false, reason: "disallowed", subcommand: built.subcommand };
      }
      const signal = runOptions.signal;
      if (signal?.aborted) {
        return { ok: false, reason: "aborted" };
      }
      if (machine.state !== "connected") {
        return { ok: false, reason: "failed", exitCode: null, stderr: "machine_unavailable" };
      }
      const timeoutSeconds =
        runOptions.timeoutMs !== undefined
          ? Math.max(1, Math.ceil(runOptions.timeoutMs / 1000))
          : defaultTimeoutSeconds;
      const opSignal = signal ?? new AbortController().signal;

      try {
        const result = await machine.exec(
          {
            argv: ["git", ...built.args],
            cwd,
            env: GIT_HARDENING_ENV,
            ...(runOptions.stdin !== undefined && { input: runOptions.stdin }),
            timeoutSeconds,
          },
          opSignal,
        );
        if (signal?.aborted) {
          return { ok: false, reason: "aborted" };
        }
        if (result.timedOut) {
          return { ok: false, reason: "timeout" };
        }
        if (result.truncated) {
          return { ok: false, reason: "failed", exitCode: result.code, stderr: "truncated" };
        }
        if (result.code !== 0) {
          return {
            ok: false,
            reason: "failed",
            exitCode: result.code,
            stderr: result.stderr.toString("utf8"),
          };
        }
        return { ok: true, stdout: result.stdout.toString("utf8") };
      } catch (error) {
        if (signal?.aborted) {
          return { ok: false, reason: "aborted" };
        }
        const stderr = error instanceof Error ? error.message : "machine_exec_failed";
        return { ok: false, reason: "failed", exitCode: null, stderr };
      }
    },
  };
}

async function execHardenedGitOrThrow(
  machine: CoreMachineTarget,
  args: readonly string[],
  cwd: string,
  signal: AbortSignal,
  options: {
    readonly stdin?: string | undefined;
    readonly timeoutSeconds?: number | undefined;
  } = {},
): Promise<{ readonly code: number | null; readonly stdout: string; readonly stderr: string }> {
  checkAborted(signal);
  const built = buildHardenedReadOnlyGitArgs(args);
  if (!built.ok) {
    throw new FilesServiceError("internal_error", `Disallowed git subcommand: ${built.subcommand}`);
  }
  const timeoutSeconds = options.timeoutSeconds ?? DEFAULT_EXEC_TIMEOUT_SECONDS;
  try {
    const result = await machine.exec(
      {
        argv: ["git", ...built.args],
        cwd,
        env: GIT_HARDENING_ENV,
        ...(options.stdin !== undefined && { input: options.stdin }),
        timeoutSeconds,
      },
      signal,
    );
    checkAborted(signal);
    if (result.timedOut) {
      throw new FilesServiceError("timeout", "Remote git command timed out.");
    }
    if (result.truncated) {
      throw new FilesServiceError("unavailable", "Remote git output exceeded maximum buffer.");
    }
    return {
      code: result.code,
      stdout: result.stdout.toString("utf8"),
      stderr: result.stderr.toString("utf8"),
    };
  } catch (error) {
    checkAborted(signal);
    if (error instanceof FilesServiceError) throw error;
    if (isMachineUnavailableError(error)) {
      throw new FilesServiceError("unavailable", "Remote machine is disconnected.");
    }
    throw new FilesServiceError("unavailable", "Failed to execute git on remote machine.");
  }
}

async function requireConnectedMachine(
  resolveMachine: MachineTargetResolver,
  machineId: string,
  signal: AbortSignal,
): Promise<CoreMachineTarget> {
  checkAborted(signal);
  let machine: CoreMachineTarget | undefined;
  try {
    machine = await resolveMachine(machineId, signal);
  } catch (error) {
    checkAborted(signal);
    if (error instanceof FilesServiceError) throw error;
    throw new FilesServiceError("unavailable", "Remote machine is disconnected.");
  }
  if (!machine || machine.state !== "connected") {
    throw new FilesServiceError("unavailable", "Remote machine is disconnected.");
  }
  return machine;
}

interface ParsedLsFilesStage {
  readonly paths: Map<string, FilesEntryKind>;
}

function parseLsFilesStage(stdout: string): ParsedLsFilesStage {
  const paths = new Map<string, FilesEntryKind>();
  if (stdout.length === 0) return { paths };
  for (const record of stdout.split("\0")) {
    if (record.length === 0) continue;
    const tab = record.indexOf("\t");
    if (tab < 0) continue;
    const meta = record.slice(0, tab);
    const rawPath = record.slice(tab + 1);
    const checked = validateRelativePath(rawPath);
    if (!checked.ok || checked.path.length === 0) continue;
    const mode = meta.slice(0, 6);
    const kind: FilesEntryKind = mode === "120000" ? "symlink" : "file";
    paths.set(checked.path, kind);
  }
  return { paths };
}

function parseNulPathList(stdout: string): readonly string[] {
  if (stdout.length === 0) return [];
  const out: string[] = [];
  for (const raw of stdout.split("\0")) {
    if (raw.length === 0) continue;
    out.push(raw);
  }
  return out;
}

interface TreeNode {
  readonly children: Map<string, { kind: FilesEntryKind; node?: TreeNode }>;
}

function createTreeNode(): TreeNode {
  return { children: new Map() };
}

function insertPathIntoSubtree(
  rootNode: TreeNode,
  segments: readonly string[],
  leafKind: FilesEntryKind,
): void {
  let cursor = rootNode;
  for (let i = 0; i < segments.length; i += 1) {
    const seg = segments[i];
    if (!seg || seg === ".git") return;
    const isLast = i === segments.length - 1;
    const existing = cursor.children.get(seg);
    if (isLast) {
      if (!existing) {
        cursor.children.set(seg, {
          kind: leafKind,
          ...(leafKind === "dir" ? { node: createTreeNode() } : {}),
        });
      }
      return;
    }
    if (!existing) {
      const nextNode = createTreeNode();
      cursor.children.set(seg, { kind: "dir", node: nextNode });
      cursor = nextNode;
    } else if (existing.kind === "dir") {
      if (!existing.node) {
        const nextNode = createTreeNode();
        existing.node = nextNode;
      }
      cursor = existing.node;
    } else {
      return;
    }
  }
}

function compactFromTreeNode(
  parentRelPath: string,
  firstName: string,
  firstNode: TreeNode | undefined,
  maxDepth: number,
): { readonly name: string; readonly path: string; readonly chain?: readonly string[] } {
  const segments: string[] = [firstName];
  let currentRel = parentRelPath === "" ? firstName : `${parentRelPath}/${firstName}`;
  let cursor = firstNode;

  while (segments.length < maxDepth && cursor && cursor.children.size === 1) {
    const sole = cursor.children.entries().next().value;
    if (!sole) break;
    const [childName, childMeta] = sole;
    if (childMeta.kind !== "dir" || !childMeta.node) break;
    segments.push(childName);
    currentRel = `${currentRel}/${childName}`;
    cursor = childMeta.node;
  }

  return segments.length > 1
    ? { name: segments.join("/"), path: currentRel, chain: segments }
    : { name: firstName, path: currentRel };
}

async function resolveRemoteIgnoredSet(
  machine: CoreMachineTarget,
  rootPath: string,
  relPaths: readonly string[],
  timeoutSeconds: number,
  signal: AbortSignal,
): Promise<ReadonlySet<string>> {
  if (relPaths.length === 0) return new Set();
  const stdin = `${relPaths.join("\0")}\0`;
  const result = await execHardenedGitOrThrow(
    machine,
    ["check-ignore", "-z", "--stdin"],
    rootPath,
    signal,
    { stdin, timeoutSeconds },
  );
  if (result.code === 0) {
    return new Set(result.stdout.split("\0").filter((item) => item.length > 0));
  }
  // Exit code 1 means none of the candidate paths are ignored.
  return new Set();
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

async function canonicalizeRemotePosixRoot(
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

async function verifyPosixPathInsideRoot(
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

function trimToPreviewBudget(bytes: Uint8Array): Uint8Array {
  if (bytes.byteLength <= OVERSIZED_PREVIEW_MAX_BYTES) return bytes;
  return bytes.subarray(0, OVERSIZED_PREVIEW_MAX_BYTES);
}

function mapCoreReadFileError(error: unknown): FilesServiceError | "not_text" {
  if (error instanceof FilesServiceError) return error;
  if (isMachineUnavailableError(error)) {
    return new FilesServiceError("unavailable", "Remote machine is disconnected.");
  }
  if (error instanceof CoreRpcError) {
    if (error.kind === "not_text") return "not_text";
    if (error.kind === "not_found") return new FilesServiceError("not_found", "File not found.");
    if (error.kind === "invalid_params") {
      return new FilesServiceError("not_file", "Path is not a regular file.");
    }
    if (error.kind === "io") {
      return new FilesServiceError("unavailable", "Could not read remote file.");
    }
  }
  return new FilesServiceError("unavailable", "Could not read remote file.");
}

async function readRemoteTextReply(
  machine: CoreMachineTarget,
  root: ResolvedWorktreeRoot,
  checkedPath: string,
  absPath: string,
  firstRead: CoreFileReadResult,
  options: WorktreeReadFileOptions,
  sensitive: boolean,
): Promise<WorktreeReadFileResult> {
  const { rootHandle, revision, maxBytes, purpose, signal } = options;
  const firstBytes = Buffer.from(firstRead.text, "utf8");

  if (firstRead.lines === 0 && firstBytes.byteLength === 0) {
    const meta: FilesFileReadMeta = {
      root: rootHandle,
      path: checkedPath,
      size: 0,
      kind: "text",
      mime: "text/plain",
      lineCount: 0,
      totalLineCount: 0,
      truncated: false,
      gitState: null,
      revision,
      mtimeMs: 0,
      sensitive,
    };
    return { meta, partial: false, chunks: emptyChunks() };
  }

  const sniff = firstBytes.subarray(0, Math.min(firstBytes.byteLength, SNIFF_BYTES));
  const classified = await classifyFileBytes(sniff, firstBytes.byteLength);
  checkAborted(signal);

  // SVG files are valid UTF-8 text so core `file.read` succeeds; classify them as images (ADR-0038).
  if (classified.kind === "image" && classified.mime === "image/svg+xml") {
    if (root.platform === "windows") {
      throw new FilesServiceError(
        "remote_machine_unsupported",
        "Image preview is not available on Windows remote machines.",
      );
    }
    let svgBytes: Uint8Array = firstBytes;
    if (firstRead.last < firstRead.lines && machine.readFile) {
      const fullSvg = await machine.readFile({ path: absPath }, signal);
      svgBytes = Buffer.from(fullSvg.text, "utf8");
    }
    if (svgBytes.byteLength > FILES_IMAGE_MAX_BYTES) {
      const meta: FilesFileReadMeta = {
        root: rootHandle,
        path: checkedPath,
        size: svgBytes.byteLength,
        kind: "binary",
        mime: "image/svg+xml",
        lineCount: null,
        totalLineCount: null,
        truncated: false,
        gitState: null,
        revision,
        mtimeMs: 0,
        sensitive,
      };
      return { meta, partial: false, chunks: emptyChunks() };
    }
    const limit =
      maxBytes !== undefined ? Math.min(svgBytes.byteLength, maxBytes) : svgBytes.byteLength;
    const partial = maxBytes !== undefined && maxBytes < svgBytes.byteLength;
    const meta: FilesFileReadMeta = {
      root: rootHandle,
      path: checkedPath,
      size: svgBytes.byteLength,
      kind: "image",
      mime: "image/svg+xml",
      lineCount: null,
      totalLineCount: null,
      truncated: false,
      gitState: null,
      revision,
      mtimeMs: 0,
      sensitive,
    };
    return { meta, partial, chunks: sliceIntoChunks(svgBytes.subarray(0, limit), signal) };
  }

  // Case 1: `file.read` returned the entire file within 2,000 lines.
  if (firstRead.last >= firstRead.lines) {
    const totalSize = firstBytes.byteLength;
    if (totalSize <= FILES_TEXT_MAX_BYTES) {
      const limit = maxBytes !== undefined ? Math.min(totalSize, maxBytes) : totalSize;
      const partial = maxBytes !== undefined && maxBytes < totalSize;
      const slice = firstBytes.subarray(0, limit);
      const lines = countTextLines(slice);
      const meta: FilesFileReadMeta = {
        root: rootHandle,
        path: checkedPath,
        size: totalSize,
        kind: "text",
        mime: classified.mime === "application/xml" ? "application/xml" : "text/plain",
        lineCount: lines,
        totalLineCount: partial ? null : firstRead.lines,
        truncated: false,
        gitState: null,
        revision,
        mtimeMs: 0,
        sensitive,
      };
      return { meta, partial, chunks: sliceIntoChunks(slice, signal) };
    }

    const preview =
      purpose === "prefetch" && maxBytes !== undefined
        ? firstBytes.subarray(0, Math.min(totalSize, maxBytes))
        : trimToPreviewBudget(firstBytes);
    const meta: FilesFileReadMeta = {
      root: rootHandle,
      path: checkedPath,
      size: totalSize,
      kind: "text",
      mime: classified.mime === "application/xml" ? "application/xml" : "text/plain",
      lineCount: countTextLines(preview),
      totalLineCount: purpose === "prefetch" && maxBytes !== undefined ? null : firstRead.lines,
      truncated: true,
      gitState: null,
      revision,
      mtimeMs: 0,
      sensitive,
    };
    return {
      meta,
      partial: purpose === "prefetch" && maxBytes !== undefined,
      chunks: sliceIntoChunks(preview, signal),
    };
  }

  // Case 2: file has > 2,000 lines. Prefetch only needs the leading `maxBytes` window.
  if (purpose === "prefetch" && maxBytes !== undefined) {
    const slice = firstBytes.subarray(0, Math.min(firstBytes.byteLength, maxBytes));
    const meta: FilesFileReadMeta = {
      root: rootHandle,
      path: checkedPath,
      size: firstBytes.byteLength,
      kind: "text",
      mime: classified.mime === "application/xml" ? "application/xml" : "text/plain",
      lineCount: countTextLines(slice),
      totalLineCount: null,
      truncated: true,
      gitState: null,
      revision,
      mtimeMs: 0,
      sensitive,
    };
    return { meta, partial: true, chunks: sliceIntoChunks(slice, signal) };
  }

  // If the first 2,000 lines already exceed 512 KiB, return them immediately without a second RPC.
  if (firstBytes.byteLength > FILES_TEXT_MAX_BYTES) {
    const preview = trimToPreviewBudget(firstBytes);
    const meta: FilesFileReadMeta = {
      root: rootHandle,
      path: checkedPath,
      size: firstBytes.byteLength,
      kind: "text",
      mime: classified.mime === "application/xml" ? "application/xml" : "text/plain",
      lineCount: countTextLines(preview),
      totalLineCount: firstRead.lines,
      truncated: true,
      gitState: null,
      revision,
      mtimeMs: 0,
      sensitive,
    };
    return { meta, partial: false, chunks: sliceIntoChunks(preview, signal) };
  }

  // First 2,000 lines fit within 512 KiB: check whether the full file is <= 512 KiB.
  let fullBytes: Uint8Array | undefined;
  if (machine.readFile) {
    try {
      const fullRead = await machine.readFile({ path: absPath }, signal);
      fullBytes = Buffer.from(fullRead.text, "utf8");
    } catch (error) {
      checkAborted(signal);
      if (isMachineUnavailableError(error)) {
        throw new FilesServiceError("unavailable", "Remote machine is disconnected.");
      }
      // File may exceed core's 8 MiB text cap; fall back to the 2,000-line truncated preview below.
      fullBytes = undefined;
    }
  }

  if (fullBytes && fullBytes.byteLength <= FILES_TEXT_MAX_BYTES) {
    const meta: FilesFileReadMeta = {
      root: rootHandle,
      path: checkedPath,
      size: fullBytes.byteLength,
      kind: "text",
      mime: classified.mime === "application/xml" ? "application/xml" : "text/plain",
      lineCount: firstRead.lines,
      totalLineCount: firstRead.lines,
      truncated: false,
      gitState: null,
      revision,
      mtimeMs: 0,
      sensitive,
    };
    return { meta, partial: false, chunks: sliceIntoChunks(fullBytes, signal) };
  }

  const preview = trimToPreviewBudget(firstBytes);
  const meta: FilesFileReadMeta = {
    root: rootHandle,
    path: checkedPath,
    size: fullBytes ? fullBytes.byteLength : firstBytes.byteLength,
    kind: "text",
    mime: classified.mime === "application/xml" ? "application/xml" : "text/plain",
    lineCount: countTextLines(preview),
    totalLineCount: firstRead.lines,
    truncated: true,
    gitState: null,
    revision,
    mtimeMs: 0,
    sensitive,
  };
  return { meta, partial: false, chunks: sliceIntoChunks(preview, signal) };
}

async function readRemoteBinaryOrImage(
  machine: CoreMachineTarget,
  root: ResolvedWorktreeRoot,
  checkedPath: string,
  absPath: string,
  timeoutSeconds: number,
  options: WorktreeReadFileOptions,
  sensitive: boolean,
): Promise<WorktreeReadFileResult> {
  const { rootHandle, revision, maxBytes, signal } = options;

  if (root.platform === "windows") {
    if (IMAGE_EXTENSION_RE.test(checkedPath)) {
      throw new FilesServiceError(
        "remote_machine_unsupported",
        "Image preview is not available on Windows remote machines.",
      );
    }
    const meta: FilesFileReadMeta = {
      root: rootHandle,
      path: checkedPath,
      size: 0,
      kind: "binary",
      mime: "application/octet-stream",
      lineCount: null,
      totalLineCount: null,
      truncated: false,
      gitState: null,
      revision,
      mtimeMs: 0,
      sensitive,
    };
    return { meta, partial: false, chunks: emptyChunks() };
  }

  let execResult;
  try {
    // Strictly pass argv `["cat", absPath]` without any shell interpolation (ADR-0038, SIGO-427).
    execResult = await machine.exec(
      { argv: ["cat", absPath], cwd: root.rootPath, timeoutSeconds },
      signal,
    );
  } catch (error) {
    checkAborted(signal);
    if (isMachineUnavailableError(error)) {
      throw new FilesServiceError("unavailable", "Remote machine is disconnected.");
    }
    throw new FilesServiceError("unavailable", "Could not read remote file.");
  }

  checkAborted(signal);
  if (execResult.timedOut) {
    throw new FilesServiceError("timeout", "Remote file read timed out.");
  }
  if (execResult.code !== 0) {
    const stderr = execResult.stderr.toString("utf8");
    if (/no such file|not found|enoent/i.test(stderr)) {
      throw new FilesServiceError("not_found", "File not found.");
    }
    if (/is a directory|eisdir/i.test(stderr)) {
      throw new FilesServiceError("not_file", "Path is a directory.");
    }
    throw new FilesServiceError("unavailable", "Could not read remote file.");
  }

  const rawBytes = execResult.stdout;
  const totalSize = execResult.truncated ? FILES_IMAGE_MAX_BYTES + 1 : rawBytes.byteLength;
  const sniff = rawBytes.subarray(0, Math.min(rawBytes.byteLength, SNIFF_BYTES));
  const classified = await classifyFileBytes(sniff, totalSize);
  checkAborted(signal);

  if (
    classified.kind === "image" &&
    !execResult.truncated &&
    rawBytes.byteLength <= FILES_IMAGE_MAX_BYTES
  ) {
    const limit =
      maxBytes !== undefined ? Math.min(rawBytes.byteLength, maxBytes) : rawBytes.byteLength;
    const partial = maxBytes !== undefined && maxBytes < rawBytes.byteLength;
    const meta: FilesFileReadMeta = {
      root: rootHandle,
      path: checkedPath,
      size: rawBytes.byteLength,
      kind: "image",
      mime: classified.mime,
      lineCount: null,
      totalLineCount: null,
      truncated: false,
      gitState: null,
      revision,
      mtimeMs: 0,
      sensitive,
    };
    return {
      meta,
      partial,
      chunks: sliceIntoChunks(rawBytes.subarray(0, limit), signal),
    };
  }

  const meta: FilesFileReadMeta = {
    root: rootHandle,
    path: checkedPath,
    size: rawBytes.byteLength,
    kind: "binary",
    mime: classified.kind === "text" ? "application/octet-stream" : classified.mime,
    lineCount: null,
    totalLineCount: null,
    truncated: false,
    gitState: null,
    revision,
    mtimeMs: 0,
    sensitive,
  };
  return { meta, partial: false, chunks: emptyChunks() };
}

/**
 * Create a `WorktreeSource` backed by a remote `hc machine` target (ADR-0038, SIGO-427).
 * Uses hardened `machine.exec` git commands for root resolution & directory listings,
 * core `file.read` for text, and POSIX argv `cat` for images.
 */
export function createMachineWorktreeSource(options: MachineWorktreeSourceOptions): WorktreeSource {
  const timeoutSeconds = options.execTimeoutSeconds ?? DEFAULT_EXEC_TIMEOUT_SECONDS;

  return {
    async resolveRoot(cwd, signal): Promise<ResolvedWorktreeRoot> {
      const machine = await requireConnectedMachine(
        options.resolveMachine,
        options.machineId,
        signal,
      );
      const topLevel = await execHardenedGitOrThrow(
        machine,
        ["rev-parse", "--show-toplevel"],
        cwd,
        signal,
        { timeoutSeconds },
      );
      if (topLevel.code !== 0 || topLevel.stdout.trim().length === 0) {
        throw new FilesServiceError(
          "remote_machine_unsupported",
          "Not available on remote machines",
        );
      }
      const rawRootPath = normalizeRemoteRoot(topLevel.stdout);
      const platform = isWindowsRemotePath(rawRootPath) ? "windows" : "posix";
      const rootPath =
        platform === "posix"
          ? await canonicalizeRemotePosixRoot(machine, rawRootPath, timeoutSeconds, signal)
          : rawRootPath;

      const branchResult = await execHardenedGitOrThrow(
        machine,
        ["symbolic-ref", "--quiet", "--short", "HEAD"],
        rootPath,
        signal,
        { timeoutSeconds },
      );
      const branch =
        branchResult.code === 0 && branchResult.stdout.trim().length > 0
          ? branchResult.stdout.trim()
          : null;

      return {
        rootPath,
        name: remoteBaseName(rootPath),
        kind: "git",
        branch,
        isRemoteMachine: true,
        machineId: machine.id,
        machineName: machine.name,
        platform,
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

      const machine = await requireConnectedMachine(
        options.resolveMachine,
        root.machineId ?? options.machineId,
        signal,
      );
      const pathspec = checked.path === "" ? [] : ["--", checked.path];

      const [stageRes, deletedRes, othersRes, ignoredRes] = await Promise.all([
        execHardenedGitOrThrow(
          machine,
          ["ls-files", "-z", "--stage", ...pathspec],
          root.rootPath,
          signal,
          {
            timeoutSeconds,
          },
        ),
        execHardenedGitOrThrow(
          machine,
          ["ls-files", "-z", "--deleted", ...pathspec],
          root.rootPath,
          signal,
          {
            timeoutSeconds,
          },
        ),
        execHardenedGitOrThrow(
          machine,
          ["ls-files", "-z", "--others", "--exclude-standard", ...pathspec],
          root.rootPath,
          signal,
          { timeoutSeconds },
        ),
        execHardenedGitOrThrow(
          machine,
          [
            "ls-files",
            "-z",
            "--others",
            "--ignored",
            "--exclude-standard",
            "--directory",
            ...pathspec,
          ],
          root.rootPath,
          signal,
          { timeoutSeconds },
        ),
      ]);

      if (
        stageRes.code !== 0 ||
        deletedRes.code !== 0 ||
        othersRes.code !== 0 ||
        ignoredRes.code !== 0
      ) {
        throw new FilesServiceError("unavailable", "Failed to list remote repository directory.");
      }

      const deletedSet = new Set(parseNulPathList(deletedRes.stdout));
      const staged = parseLsFilesStage(stageRes.stdout);
      const untracked = parseNulPathList(othersRes.stdout);
      let ignoredEntries = parseNulPathList(ignoredRes.stdout);

      // When expanding inside an ignored directory, `--directory` collapses the query to `<dir>/`;
      // re-run without `--directory` to list children inside that ignored directory.
      if (
        checked.path !== "" &&
        ignoredEntries.length === 1 &&
        ignoredEntries[0] === `${checked.path}/`
      ) {
        const expandedIgnored = await execHardenedGitOrThrow(
          machine,
          ["ls-files", "-z", "--others", "--ignored", "--exclude-standard", "--", checked.path],
          root.rootPath,
          signal,
          { timeoutSeconds },
        );
        if (expandedIgnored.code === 0) {
          ignoredEntries = parseNulPathList(expandedIgnored.stdout);
        }
      }

      const prefix = checked.path === "" ? "" : `${checked.path}/`;
      const subtree = createTreeNode();
      const ignoredDirect = new Set<string>();
      let exactNonDirMatch = false;

      const addRelative = (fullPath: string, kind: FilesEntryKind, markIgnored: boolean): void => {
        if (checked.path !== "" && fullPath === checked.path) {
          exactNonDirMatch = true;
          return;
        }
        if (prefix !== "" && !fullPath.startsWith(prefix)) return;
        const remainder = prefix === "" ? fullPath : fullPath.slice(prefix.length);
        if (remainder.length === 0) return;
        const segments = remainder.split("/").filter((s) => s.length > 0);
        if (segments.length === 0) return;
        const first = segments[0];
        if (!first || first === ".git") return;
        insertPathIntoSubtree(subtree, segments, kind);
        if (markIgnored) {
          const directRel = checked.path === "" ? first : `${checked.path}/${first}`;
          ignoredDirect.add(directRel);
        }
      };

      for (const [trackedPath, kind] of staged.paths) {
        if (deletedSet.has(trackedPath)) continue;
        addRelative(trackedPath, kind, false);
      }

      for (const rawPath of untracked) {
        const normalized = validateRelativePath(rawPath);
        if (!normalized.ok || normalized.path.length === 0) continue;
        addRelative(normalized.path, "file", false);
      }

      for (const rawIgnored of ignoredEntries) {
        const isDirEntry = rawIgnored.endsWith("/");
        const trimmed = isDirEntry ? rawIgnored.slice(0, -1) : rawIgnored;
        const normalized = validateRelativePath(trimmed);
        if (!normalized.ok || normalized.path.length === 0) continue;
        addRelative(normalized.path, isDirEntry ? "dir" : "file", true);
      }

      if (checked.path !== "" && subtree.children.size === 0) {
        if (exactNonDirMatch) {
          throw new FilesServiceError("not_directory", "Target path is not a directory.");
        }
        throw new FilesServiceError("not_found", "Path not found.");
      }

      const raw: RawDirEntry[] = [];
      for (const [name, meta] of subtree.children) {
        const relPath = checked.path === "" ? name : `${checked.path}/${name}`;
        raw.push({ name, relPath, kind: meta.kind });
      }
      raw.sort(compareEntries);

      const truncated = raw.length > maxEntries;
      const bounded = truncated ? raw.slice(0, maxEntries) : raw;

      const checkedIgnored = await resolveRemoteIgnoredSet(
        machine,
        root.rootPath,
        bounded.map((entry) => entry.relPath),
        timeoutSeconds,
        signal,
      );

      const entries: FilesDirEntry[] = [];
      for (const item of bounded) {
        const isIgnored = checkedIgnored.has(item.relPath) || ignoredDirect.has(item.relPath);
        if (item.kind === "dir" && !isIgnored && maxChainDepth > 1) {
          const compacted = compactFromTreeNode(
            checked.path,
            item.name,
            subtree.children.get(item.name)?.node,
            maxChainDepth,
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

    async readFile(
      root,
      relativePath,
      readOptions: WorktreeReadFileOptions,
    ): Promise<WorktreeReadFileResult> {
      const { purpose, signal } = readOptions;
      checkAborted(signal);
      const checked = validateRelativePath(relativePath);
      if (!checked.ok || checked.path === "") {
        throw new FilesServiceError(
          checked.ok ? "not_file" : "invalid_path",
          checked.ok ? "Path is a directory." : checked.reason,
        );
      }

      const sensitive = isSensitiveFilePath(checked.path);
      if (purpose === "prefetch" && sensitive) {
        throw new FilesServiceError(
          "sensitive_prefetch_denied",
          "Sensitive files cannot be prefetched.",
        );
      }

      const machine = await requireConnectedMachine(
        options.resolveMachine,
        root.machineId ?? options.machineId,
        signal,
      );
      const absPath = joinRemotePath(root.rootPath, checked.path);

      if (root.platform !== "windows") {
        await verifyPosixPathInsideRoot(machine, root.rootPath, absPath, timeoutSeconds, signal);
      }

      let firstRead: CoreFileReadResult | undefined;
      if (!machine.readFile) {
        throw new FilesServiceError("unavailable", "Remote file reading is not available.");
      }
      try {
        firstRead = await machine.readFile(
          { path: absPath, offset: 1, limit: FILES_TEXT_MAX_LINES },
          signal,
        );
      } catch (error) {
        checkAborted(signal);
        const mapped = mapCoreReadFileError(error);
        if (mapped !== "not_text") {
          throw mapped;
        }
      }

      if (firstRead !== undefined) {
        return readRemoteTextReply(
          machine,
          root,
          checked.path,
          absPath,
          firstRead,
          readOptions,
          sensitive,
        );
      }

      return readRemoteBinaryOrImage(
        machine,
        root,
        checked.path,
        absPath,
        timeoutSeconds,
        readOptions,
        sensitive,
      );
    },

    async readDiff(
      root,
      relativePath,
      diffOptions: WorktreeDiffOptions,
    ): Promise<WorktreeDiffResult> {
      const { rootHandle, revision, signal } = diffOptions;
      checkAborted(signal);
      if (root.kind !== "git") {
        throw new FilesServiceError(
          "unavailable",
          "Diff is only available inside a Git repository.",
        );
      }
      const checked = validateRelativePath(relativePath);
      if (!checked.ok || checked.path === "") {
        throw new FilesServiceError(
          checked.ok ? "not_file" : "invalid_path",
          checked.ok ? "Path is a directory." : checked.reason,
        );
      }

      const machine = await requireConnectedMachine(
        options.resolveMachine,
        root.machineId ?? options.machineId,
        signal,
      );
      const absPath = joinRemotePath(root.rootPath, checked.path);

      if (root.platform !== "windows") {
        await verifyPosixPathInsideRoot(machine, root.rootPath, absPath, timeoutSeconds, signal);
      }

      const git = createMachineGitRunner(machine, { timeoutSeconds });
      const statusResult = await git.run(
        [
          "--no-optional-locks",
          "status",
          "--porcelain=v2",
          "-z",
          "--untracked-files=all",
          "--no-renames",
          "--",
          checked.path,
        ],
        root.rootPath,
        { timeoutMs: FILES_DIFF_DEADLINE_MS, signal },
      );
      checkAborted(signal);
      if (!statusResult.ok) {
        if (statusResult.reason === "timeout") {
          throw new FilesServiceError("timeout", "Remote git status timed out.");
        }
        if (statusResult.reason === "aborted") {
          throw new FilesServiceError("cancelled", "Operation cancelled.");
        }
        throw new FilesServiceError("unavailable", "Could not inspect remote Git status.");
      }

      const statusEntry = parsePorcelainV2Status(statusResult.stdout).find(
        (entry) => entry.path === checked.path,
      );

      // Untracked remote file: read via core `file.read` and synthesize all-added hunk on the server.
      if (statusEntry?.untracked) {
        if (!machine.readFile) {
          throw new FilesServiceError("unavailable", "Remote file reading is not available.");
        }
        let firstRead: CoreFileReadResult;
        try {
          firstRead = await machine.readFile(
            { path: absPath, offset: 1, limit: FILES_TEXT_MAX_LINES },
            signal,
          );
        } catch (error) {
          checkAborted(signal);
          const mapped = mapCoreReadFileError(error);
          if (mapped === "not_text") {
            return {
              meta: buildFileDiffMeta({
                root: rootHandle,
                path: checked.path,
                status: "untracked",
                added: 0,
                removed: 0,
                binary: true,
                oversized: false,
                untracked: true,
                revision,
              }),
              hunks: [],
            };
          }
          throw mapped;
        }

        let text = firstRead.text;
        let byteSize = Buffer.byteLength(text, "utf8");
        if (byteSize > FILES_DIFF_MAX_BYTES) {
          return {
            meta: buildFileDiffMeta({
              root: rootHandle,
              path: checked.path,
              status: "untracked",
              added: 0,
              removed: 0,
              binary: false,
              oversized: true,
              untracked: true,
              revision,
            }),
            hunks: [],
          };
        }
        if (firstRead.last < firstRead.lines) {
          try {
            const fullRead = await machine.readFile({ path: absPath }, signal);
            text = fullRead.text;
            byteSize = Buffer.byteLength(text, "utf8");
          } catch (error) {
            checkAborted(signal);
            if (isMachineUnavailableError(error)) {
              throw new FilesServiceError("unavailable", "Remote machine is disconnected.");
            }
            byteSize = FILES_DIFF_MAX_BYTES + 1;
          }
          if (byteSize > FILES_DIFF_MAX_BYTES) {
            return {
              meta: buildFileDiffMeta({
                root: rootHandle,
                path: checked.path,
                status: "untracked",
                added: 0,
                removed: 0,
                binary: false,
                oversized: true,
                untracked: true,
                revision,
              }),
              hunks: [],
            };
          }
        }

        const rawBytes = Buffer.from(text, "utf8");
        const sniff = rawBytes.subarray(0, Math.min(rawBytes.byteLength, SNIFF_BYTES));
        const classified = await classifyFileBytes(sniff, rawBytes.byteLength);
        if (classified.kind !== "text") {
          return {
            meta: buildFileDiffMeta({
              root: rootHandle,
              path: checked.path,
              status: "untracked",
              added: 0,
              removed: 0,
              binary: true,
              oversized: false,
              untracked: true,
              revision,
            }),
            hunks: [],
          };
        }

        const synthesized = synthesizeUntrackedDiff(text);
        return {
          meta: buildFileDiffMeta({
            root: rootHandle,
            path: checked.path,
            status: "untracked",
            added: synthesized.added,
            removed: synthesized.removed,
            binary: false,
            oversized: false,
            untracked: true,
            revision,
          }),
          hunks: synthesized.hunks,
        };
      }

      const fallbackStatus: FilesDiffStatus = statusEntry ? statusEntry.status : "unchanged";

      // Best-effort POSIX size pre-check so >512 KiB modified files skip `git diff` cleanly.
      if (root.platform !== "windows" && fallbackStatus !== "deleted") {
        try {
          const wc = await machine.exec(
            { argv: ["wc", "-c", absPath], cwd: root.rootPath, timeoutSeconds },
            signal,
          );
          checkAborted(signal);
          if (wc.code === 0 && !wc.timedOut && !wc.truncated) {
            const firstToken = wc.stdout.toString("utf8").trim().split(/\s+/)[0];
            const remoteSize = firstToken ? Number.parseInt(firstToken, 10) : Number.NaN;
            if (Number.isFinite(remoteSize) && remoteSize > FILES_DIFF_MAX_BYTES) {
              let isBinary = false;
              if (machine.readFile) {
                try {
                  await machine.readFile({ path: absPath, offset: 1, limit: 1 }, signal);
                } catch (error) {
                  checkAborted(signal);
                  if (mapCoreReadFileError(error) === "not_text") {
                    isBinary = true;
                  }
                }
              }
              return {
                meta: buildFileDiffMeta({
                  root: rootHandle,
                  path: checked.path,
                  status: fallbackStatus,
                  added: 0,
                  removed: 0,
                  binary: isBinary,
                  oversized: !isBinary,
                  untracked: false,
                  revision,
                }),
                hunks: [],
              };
            }
          }
        } catch (error) {
          checkAborted(signal);
          if (isMachineUnavailableError(error)) {
            throw new FilesServiceError("unavailable", "Remote machine is disconnected.");
          }
          // Ignore missing `wc` utility and proceed to hardened `git diff`.
        }
      }

      const diffRaw = await runHardenedFileDiff(git, root.rootPath, checked.path, signal);
      if (diffRaw.oversized) {
        return {
          meta: buildFileDiffMeta({
            root: rootHandle,
            path: checked.path,
            status: fallbackStatus === "unchanged" ? "modified" : fallbackStatus,
            added: 0,
            removed: 0,
            binary: false,
            oversized: true,
            untracked: false,
            revision,
          }),
          hunks: [],
        };
      }

      const parsed = parseUnifiedDiff(diffRaw.stdout);
      const resolvedStatus: FilesDiffStatus =
        statusEntry?.status ??
        parsed.detectedStatus ??
        (parsed.hunks.length > 0 || parsed.binary ? "modified" : "unchanged");

      if (parsed.binary) {
        return {
          meta: buildFileDiffMeta({
            root: rootHandle,
            path: checked.path,
            status: resolvedStatus,
            added: 0,
            removed: 0,
            binary: true,
            oversized: false,
            untracked: false,
            revision,
          }),
          hunks: [],
        };
      }

      return {
        meta: buildFileDiffMeta({
          root: rootHandle,
          path: checked.path,
          status: resolvedStatus,
          added: parsed.added,
          removed: parsed.removed,
          binary: false,
          oversized: false,
          untracked: false,
          revision,
        }),
        hunks: parsed.hunks,
      };
    },
  };
}

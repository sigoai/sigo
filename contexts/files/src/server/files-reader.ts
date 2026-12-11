import { randomUUID } from "node:crypto";
import { realpath } from "node:fs/promises";
import { basename, dirname, posix, relative, sep } from "node:path";

import type { TerminalReference } from "@sigo/terminals/contract";

import {
  FILES_DIFF_DEADLINE_MS,
  FILES_DIR_LIST_DEADLINE_MS,
  FILES_DIR_LIST_MAX_CHAIN_DEPTH,
  FILES_DIR_LIST_MAX_ENTRIES,
  FILES_FILE_READ_DEADLINE_MS,
  FILES_ROOT_OPEN_DEADLINE_MS,
  FILES_TERMINAL_RESOLVE_DEADLINE_MS,
  isSensitiveFilePath,
  validateRelativePath,
  type FilesDirEntry,
  type FilesFileReadPurpose,
  type FilesRootInfo,
  type FilesTerminalPathTarget,
  type FilesTerminalResolveMode,
} from "../contract.ts";
import { isWindowsRemotePath, type MachineTargetResolver } from "./machine-worktree-source.ts";
import { resolveLocalTerminalPath, resolveRemoteTerminalPath } from "./terminal-path-resolver.ts";
import {
  canonicalWorktreeRootKey,
  FilesServiceError,
  type ResolvedWorktreeRoot,
  type WorktreeDiffResult,
  type WorktreeReadFileResult,
  type WorktreeSource,
} from "./worktree-source.ts";

// Application service enforcing opaque Files root handles, path safety, limits, and server deadlines (ADR-0038).

export interface TerminalLocation {
  readonly cwd: string;
  readonly isRemoteMachine: boolean;
  /** Permanent core id of the remote `hc machine` target when `isRemoteMachine` is true. */
  readonly machineId?: string | undefined;
  /** Local core's alias for the remote `hc machine` target when `isRemoteMachine` is true. */
  readonly machineName?: string | undefined;
}

export type ResolveTerminalLocation = (
  reference: TerminalReference,
  signal: AbortSignal,
) => Promise<TerminalLocation | undefined>;

export interface FileTargetLocation {
  readonly isRemoteMachine: boolean;
  /** Permanent core id of the remote `hc machine` target when `isRemoteMachine` is true. */
  readonly machineId?: string | undefined;
  /** Local core's alias for the remote `hc machine` target when `isRemoteMachine` is true. */
  readonly machineName?: string | undefined;
}

export interface FilesRootOpenFileTarget {
  readonly environmentId: string;
  readonly coreId: string;
  readonly path: string;
}

export interface FilesRootOpenSpaceTarget {
  readonly environmentId: string;
  readonly coreId: string;
  readonly spaceId: string;
}

export type ResolveSpaceLocation = (
  target: FilesRootOpenSpaceTarget,
  signal: AbortSignal,
) => Promise<TerminalLocation | undefined>;

export interface FilesRootForFileResult {
  readonly root: FilesRootInfo;
  readonly relativePath: string;
}

export type FilesTerminalResolveResult =
  | { readonly found: false }
  | {
      readonly found: true;
      readonly root?: FilesRootInfo | undefined;
      readonly relativePath?: string | undefined;
      readonly matchedLiteral?: boolean | undefined;
    };

export type ResolveFileTarget = (
  target: Pick<FilesRootOpenFileTarget, "environmentId" | "coreId">,
  signal: AbortSignal,
) => Promise<FileTargetLocation | undefined>;

/**
 * Authorization provenance for `root.open_file`:
 * - `"layout"`: path is explicitly pinned in an active `LayoutSnapshot` `{ file: { path } }` block on that core.
 * - `"terminal_root"`: path lies inside an authorized live terminal's Files root on that core.
 */
export type FilePanePathAuthorization = "layout" | "terminal_root";

export type AuthorizeFilePanePath = (
  target: FilesRootOpenFileTarget,
  signal: AbortSignal,
) => Promise<FilePanePathAuthorization | undefined>;

export interface FilesReaderOptions {
  readonly source: WorktreeSource;
  /** Optional resolver returning a `WorktreeSource` for remote `hc machine` terminals (SIGO-427). */
  readonly resolveMachineSource?: ((machineId: string) => WorktreeSource | undefined) | undefined;
  /** Optional resolver returning a connected `CoreMachineTarget` for remote terminal path resolution (SIGO-429). */
  readonly resolveMachine?: MachineTargetResolver | undefined;
  readonly resolveTerminal: ResolveTerminalLocation;
  /** Optional resolver mapping `(environmentId, coreId)` to local vs remote machine target for File panes (SIGO-432). */
  readonly resolveFileTarget?: ResolveFileTarget | undefined;
  /** Server-side authorization check for `root.open_file` (must verify active LayoutSnapshot file block or live terminal root). */
  readonly authorizeFilePanePath?: AuthorizeFilePanePath | undefined;
  /** Optional resolver mapping a Space (Project repository) to a directory on the target core for empty tabs (SIGO-606). */
  readonly resolveSpace?: ResolveSpaceLocation | undefined;
  readonly maxDirEntries?: number | undefined;
  readonly maxChainDepth?: number | undefined;
  readonly rootOpenDeadlineMs?: number | undefined;
  readonly terminalResolveDeadlineMs?: number | undefined;
  readonly dirListDeadlineMs?: number | undefined;
  readonly fileReadDeadlineMs?: number | undefined;
  readonly fileDiffDeadlineMs?: number | undefined;
}

export interface FilesReadFileOptions {
  readonly maxBytes?: number | undefined;
  readonly purpose?: FilesFileReadPurpose | undefined;
}

export interface FilesDirListResult {
  readonly root: string;
  readonly path: string;
  readonly entries: readonly FilesDirEntry[];
  readonly truncated: boolean;
}

export interface ManagedFilesRoot {
  readonly info: FilesRootInfo;
  readonly resolved: ResolvedWorktreeRoot;
  /**
   * When set, this handle is scoped strictly to a single pinned non-repo LayoutSnapshot file:
   * `dir.list`, `search`, and reads of any sibling path are refused with `outside_root`.
   */
  readonly scopedFilePath?: string | undefined;
}

export interface FilesReader {
  openRoot(reference: TerminalReference, signal: AbortSignal): Promise<FilesRootInfo>;
  openRootForFile?(
    target: FilesRootOpenFileTarget,
    signal: AbortSignal,
  ): Promise<FilesRootForFileResult>;
  openRootForSpace?(target: FilesRootOpenSpaceTarget, signal: AbortSignal): Promise<FilesRootInfo>;
  resolveTerminalPath?(
    reference: TerminalReference,
    target: FilesTerminalPathTarget,
    mode: FilesTerminalResolveMode,
    signal: AbortSignal,
  ): Promise<FilesTerminalResolveResult>;
  listDir(
    rootHandle: string,
    relativePath: string,
    signal: AbortSignal,
  ): Promise<FilesDirListResult>;
  readFile(
    rootHandle: string,
    relativePath: string,
    options: FilesReadFileOptions,
    signal: AbortSignal,
  ): Promise<WorktreeReadFileResult>;
  readDiff(
    rootHandle: string,
    relativePath: string,
    signal: AbortSignal,
  ): Promise<WorktreeDiffResult>;
  /** Look up an already-opened opaque root handle (used by Stage 3 file.read / status / watch services). */
  getRoot(rootHandle: string): ManagedFilesRoot | undefined;
}

async function runWithDeadline<T>(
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

function isValidAbsolutePath(value: string): boolean {
  if (value.length === 0 || value.length > 4096) return false;
  for (let i = 0; i < value.length; i += 1) {
    const code = value.charCodeAt(i);
    if (code <= 0x1f || code === 0x7f) return false;
  }
  return value.startsWith("/") || /^[A-Za-z]:[\\/]/.test(value) || value.startsWith("\\\\");
}

function splitParentDir(
  filePath: string,
  isRemoteMachine: boolean,
): { readonly parentDir: string; readonly fileName: string } {
  if (isRemoteMachine) {
    const normalized = filePath.replace(/\\/g, "/");
    return { parentDir: posix.dirname(normalized), fileName: posix.basename(normalized) };
  }
  return { parentDir: dirname(filePath), fileName: basename(filePath) };
}

function toPosixRelative(rootPath: string, filePath: string): string | undefined {
  const rel = relative(rootPath, filePath);
  if (!rel || rel === "." || rel.startsWith("..") || rel.includes("\0")) return undefined;
  const normalized = sep === "/" ? rel : rel.split(sep).join("/");
  const checked = validateRelativePath(normalized);
  return checked.ok && checked.path !== "" ? checked.path : undefined;
}

function remotePosixRelative(rootPath: string, filePath: string): string | undefined {
  const normalizedRoot = rootPath.replace(/\\/g, "/").replace(/\/+$/, "");
  const normalizedFile = filePath.replace(/\\/g, "/");
  const rel = posix.relative(normalizedRoot, normalizedFile);
  if (!rel || rel === "." || rel.startsWith("..")) return undefined;
  const checked = validateRelativePath(rel);
  return checked.ok && checked.path !== "" ? checked.path : undefined;
}

async function resolveLocalCanonicalFilePath(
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

export function createFilesReader(options: FilesReaderOptions): FilesReader {
  const maxEntries = options.maxDirEntries ?? FILES_DIR_LIST_MAX_ENTRIES;
  const maxChainDepth = options.maxChainDepth ?? FILES_DIR_LIST_MAX_CHAIN_DEPTH;
  const rootOpenDeadlineMs = options.rootOpenDeadlineMs ?? FILES_ROOT_OPEN_DEADLINE_MS;
  const terminalResolveDeadlineMs =
    options.terminalResolveDeadlineMs ?? FILES_TERMINAL_RESOLVE_DEADLINE_MS;
  const dirListDeadlineMs = options.dirListDeadlineMs ?? FILES_DIR_LIST_DEADLINE_MS;
  const fileReadDeadlineMs = options.fileReadDeadlineMs ?? FILES_FILE_READ_DEADLINE_MS;
  const fileDiffDeadlineMs = options.fileDiffDeadlineMs ?? FILES_DIFF_DEADLINE_MS;

  const rootsByHandle = new Map<string, ManagedFilesRoot>();
  const handlesByCanonicalPath = new Map<string, string>();
  const scopedHandlesByKey = new Map<string, string>();

  function resolveSourceForRoot(root: ResolvedWorktreeRoot): WorktreeSource {
    if (!root.isRemoteMachine) return options.source;
    const machineSource = root.machineId
      ? options.resolveMachineSource?.(root.machineId)
      : undefined;
    if (!machineSource) {
      throw new FilesServiceError("remote_machine_unsupported", "Not available on remote machines");
    }
    return machineSource;
  }

  function registerResolvedRoot(resolved: ResolvedWorktreeRoot): FilesRootInfo {
    const canonicalKey = canonicalWorktreeRootKey(resolved);
    const existingHandle = handlesByCanonicalPath.get(canonicalKey);
    if (existingHandle) {
      const existing = rootsByHandle.get(existingHandle);
      if (existing) {
        const updatedInfo: FilesRootInfo = {
          ...existing.info,
          name: resolved.name,
          kind: resolved.kind,
          branch: resolved.branch,
          isRemoteMachine: resolved.isRemoteMachine,
          rootPath: resolved.rootPath,
        };
        rootsByHandle.set(existingHandle, { info: updatedInfo, resolved });
        return updatedInfo;
      }
    }
    const handle = randomUUID();
    const info: FilesRootInfo = {
      handle,
      name: resolved.name,
      kind: resolved.kind,
      branch: resolved.branch,
      isRemoteMachine: resolved.isRemoteMachine,
      revision: 1,
      rootPath: resolved.rootPath,
    };
    rootsByHandle.set(handle, { info, resolved });
    handlesByCanonicalPath.set(canonicalKey, handle);
    return info;
  }

  function registerScopedFileRoot(
    resolved: ResolvedWorktreeRoot,
    scopedFilePath: string,
  ): FilesRootInfo {
    const scopedKey = `${canonicalWorktreeRootKey(resolved)}\0${scopedFilePath}`;
    const existingHandle = scopedHandlesByKey.get(scopedKey);
    if (existingHandle) {
      const existing = rootsByHandle.get(existingHandle);
      if (existing) {
        return existing.info;
      }
    }
    const handle = randomUUID();
    const info: FilesRootInfo = {
      handle,
      name: resolved.name,
      kind: resolved.kind,
      branch: resolved.branch,
      isRemoteMachine: resolved.isRemoteMachine,
      revision: 1,
      rootPath: resolved.rootPath,
    };
    rootsByHandle.set(handle, { info, resolved, scopedFilePath });
    scopedHandlesByKey.set(scopedKey, handle);
    return info;
  }

  function findOpenRootContainingFile(
    location: FileTargetLocation,
    filePath: string,
  ): FilesRootForFileResult | undefined {
    let best:
      | { readonly root: FilesRootInfo; readonly relativePath: string; readonly rootLen: number }
      | undefined;
    for (const managed of rootsByHandle.values()) {
      if (managed.scopedFilePath !== undefined) continue;
      if (managed.resolved.isRemoteMachine !== location.isRemoteMachine) continue;
      if (location.isRemoteMachine && managed.resolved.machineId !== location.machineId) continue;
      const rel = location.isRemoteMachine
        ? remotePosixRelative(managed.resolved.rootPath, filePath)
        : toPosixRelative(managed.resolved.rootPath, filePath);
      if (!rel) continue;
      if (!best || managed.resolved.rootPath.length > best.rootLen) {
        best = { root: managed.info, relativePath: rel, rootLen: managed.resolved.rootPath.length };
      }
    }
    return best ? { root: best.root, relativePath: best.relativePath } : undefined;
  }

  function selectSourceForLocation(location: FileTargetLocation): WorktreeSource {
    if (!location.isRemoteMachine) return options.source;
    const machineSource = location.machineId
      ? options.resolveMachineSource?.(location.machineId)
      : undefined;
    if (!machineSource) {
      throw new FilesServiceError("remote_machine_unsupported", "Not available on remote machines");
    }
    return machineSource;
  }

  function openScopedTerminalFileRoot(
    location: TerminalLocation,
    resolvedFile: string,
  ): FilesRootForFileResult | undefined {
    const { parentDir, fileName } = splitParentDir(resolvedFile, location.isRemoteMachine);
    const checkedName = validateRelativePath(fileName);
    if (!checkedName.ok || checkedName.path === "") {
      return undefined;
    }
    const scopedRoot: ResolvedWorktreeRoot = location.isRemoteMachine
      ? {
          rootPath: parentDir,
          name: parentDir,
          kind: "directory",
          branch: null,
          isRemoteMachine: true,
          machineId: location.machineId,
          machineName: location.machineName,
          platform: isWindowsRemotePath(resolvedFile) ? "windows" : "posix",
        }
      : {
          rootPath: parentDir,
          name: parentDir,
          kind: "directory",
          branch: null,
          isRemoteMachine: false,
        };
    return {
      root: registerScopedFileRoot(scopedRoot, checkedName.path),
      relativePath: checkedName.path,
    };
  }

  return {
    async openRoot(reference, signal): Promise<FilesRootInfo> {
      return runWithDeadline(signal, rootOpenDeadlineMs, async (opSignal) => {
        const location = await options.resolveTerminal(reference, opSignal);
        if (!location) {
          throw new FilesServiceError("terminal_not_found", "Terminal could not be found.");
        }
        const targetSource = selectSourceForLocation(location);
        const resolved = await targetSource.resolveRoot(location.cwd, opSignal);
        return registerResolvedRoot(resolved);
      });
    },

    async openRootForFile(target, signal): Promise<FilesRootForFileResult> {
      if (!isValidAbsolutePath(target.path)) {
        throw new FilesServiceError("invalid_path", "Expected an absolute file path.");
      }
      return runWithDeadline(signal, rootOpenDeadlineMs, async (opSignal) => {
        const location = options.resolveFileTarget
          ? await options.resolveFileTarget(
              { environmentId: target.environmentId, coreId: target.coreId },
              opSignal,
            )
          : { isRemoteMachine: false };
        if (!location) {
          throw new FilesServiceError("root_not_found", "Target core could not be found.");
        }
        const { parentDir } = splitParentDir(target.path, location.isRemoteMachine);
        const canonicalFilePath = location.isRemoteMachine
          ? target.path
          : await resolveLocalCanonicalFilePath(target.path, parentDir);

        // Fast path: if the path is already inside an authorized terminal root opened on this target, reuse it.
        if (canonicalFilePath) {
          const existing = findOpenRootContainingFile(location, canonicalFilePath);
          if (existing) return existing;
        }

        // Fail closed unless the server explicitly authorizes this path as an active LayoutSnapshot file pane
        // or inside an authorized terminal root on the target core.
        const authorization = options.authorizeFilePanePath
          ? await options.authorizeFilePanePath(target, opSignal)
          : undefined;
        if (!authorization) {
          throw new FilesServiceError(
            "outside_root",
            "File path is not inside an authorized Files root or layout File pane.",
          );
        }

        const targetSource = selectSourceForLocation(location);
        const resolved = await targetSource.resolveRoot(parentDir, opSignal);

        const relativePath = location.isRemoteMachine
          ? remotePosixRelative(resolved.rootPath, target.path)
          : canonicalFilePath
            ? toPosixRelative(resolved.rootPath, canonicalFilePath)
            : undefined;
        if (!relativePath) {
          throw new FilesServiceError("outside_root", "File path is outside the resolved root.");
        }

        // For a non-repo file authorized only via a LayoutSnapshot file block, scope the handle strictly to that
        // single file so `dirname(path)` is never exposed as a browsable directory root.
        const root =
          resolved.kind === "directory" && authorization === "layout"
            ? registerScopedFileRoot(resolved, relativePath)
            : registerResolvedRoot(resolved);
        return { root, relativePath };
      });
    },

    async openRootForSpace(target, signal): Promise<FilesRootInfo> {
      return runWithDeadline(signal, rootOpenDeadlineMs, async (opSignal) => {
        const location = options.resolveSpace
          ? await options.resolveSpace(target, opSignal)
          : undefined;
        if (!location) {
          throw new FilesServiceError("root_not_found", "Project folder could not be found.");
        }
        const targetSource = selectSourceForLocation(location);
        const resolved = await targetSource.resolveRoot(location.cwd, opSignal);
        return registerResolvedRoot(resolved);
      });
    },

    async resolveTerminalPath(
      reference,
      target,
      mode,
      signal,
    ): Promise<FilesTerminalResolveResult> {
      return runWithDeadline(signal, terminalResolveDeadlineMs, async (opSignal) => {
        const location = await options.resolveTerminal(reference, opSignal);
        if (!location) {
          throw new FilesServiceError("terminal_not_found", "Terminal could not be found.");
        }

        let resolvedEntry;
        if (location.isRemoteMachine) {
          const machine = location.machineId
            ? await options.resolveMachine?.(location.machineId, opSignal)
            : undefined;
          if (!machine || machine.state !== "connected") {
            throw new FilesServiceError("unavailable", "Remote machine is disconnected.");
          }
          const timeoutSeconds = Math.max(1, Math.ceil(terminalResolveDeadlineMs / 1000));
          resolvedEntry = await resolveRemoteTerminalPath(
            machine,
            location.cwd,
            target,
            timeoutSeconds,
            opSignal,
          );
        } else {
          resolvedEntry = await resolveLocalTerminalPath(target, opSignal);
        }

        if (!resolvedEntry) {
          return { found: false };
        }
        const literalFlag = resolvedEntry.matchedLiteral ? ({ matchedLiteral: true } as const) : {};
        if (mode === "check") {
          return { found: true, ...literalFlag };
        }

        const resolvedFile = resolvedEntry.path;
        // Prefer an existing authorized non-scoped Files root containing this file.
        const existing = findOpenRootContainingFile(location, resolvedFile);
        if (existing) {
          return {
            found: true,
            root: existing.root,
            relativePath: existing.relativePath,
            ...literalFlag,
          };
        }

        // Next check whether the file lies inside this terminal's own Files root.
        try {
          const targetSource = selectSourceForLocation(location);
          const termRoot = await targetSource.resolveRoot(location.cwd, opSignal);
          const rel = location.isRemoteMachine
            ? remotePosixRelative(termRoot.rootPath, resolvedFile)
            : toPosixRelative(termRoot.rootPath, resolvedFile);
          if (rel) {
            return {
              found: true,
              root: registerResolvedRoot(termRoot),
              relativePath: rel,
              ...literalFlag,
            };
          }
        } catch (error) {
          if (
            error instanceof FilesServiceError &&
            (error.code === "cancelled" || error.code === "timeout")
          ) {
            throw error;
          }
          // Terminal cwd may be non-repo on a remote machine or unavailable: fall through to single-file scoped handle.
        }

        // Outside every Files root (ADR-0038): issue a strictly single-file scoped handle so Peek can read
        // THIS exact file printed by the user's terminal without exposing `dirname(path)` as a directory root.
        const scoped = openScopedTerminalFileRoot(location, resolvedFile);
        return scoped
          ? { found: true, root: scoped.root, relativePath: scoped.relativePath, ...literalFlag }
          : { found: false };
      });
    },

    async listDir(rootHandle, relativePath, signal): Promise<FilesDirListResult> {
      const checked = validateRelativePath(relativePath);
      if (!checked.ok) {
        throw new FilesServiceError("invalid_path", checked.reason);
      }
      const managed = rootsByHandle.get(rootHandle);
      if (!managed) {
        throw new FilesServiceError("root_not_found", "Unknown Files root handle.");
      }
      if (managed.scopedFilePath !== undefined) {
        throw new FilesServiceError(
          "outside_root",
          "Directory listing is not allowed for a single-file root.",
        );
      }
      const source = resolveSourceForRoot(managed.resolved);
      return runWithDeadline(signal, dirListDeadlineMs, async (opSignal) => {
        const listed = await source.listDir(managed.resolved, checked.path, {
          maxEntries,
          maxChainDepth,
          signal: opSignal,
        });
        return {
          root: rootHandle,
          path: checked.path,
          entries: listed.entries,
          truncated: listed.truncated,
        };
      });
    },

    async readFile(rootHandle, relativePath, readOptions, signal): Promise<WorktreeReadFileResult> {
      const checked = validateRelativePath(relativePath);
      if (!checked.ok || checked.path === "") {
        throw new FilesServiceError(
          checked.ok ? "not_file" : "invalid_path",
          checked.ok ? "Path is a directory." : checked.reason,
        );
      }
      if (readOptions.purpose === "prefetch" && isSensitiveFilePath(checked.path)) {
        throw new FilesServiceError(
          "sensitive_prefetch_denied",
          "Sensitive files cannot be prefetched.",
        );
      }
      const managed = rootsByHandle.get(rootHandle);
      if (!managed) {
        throw new FilesServiceError("root_not_found", "Unknown Files root handle.");
      }
      if (managed.scopedFilePath !== undefined && checked.path !== managed.scopedFilePath) {
        throw new FilesServiceError("outside_root", "File path is outside the scoped file root.");
      }
      const source = resolveSourceForRoot(managed.resolved);
      if (!source.readFile) {
        throw new FilesServiceError("unavailable", "File reading is not available on this source.");
      }

      if (signal.aborted) {
        throw new FilesServiceError("cancelled", "Operation cancelled.");
      }
      const deadline = new AbortController();
      let timedOut = false;
      const timer = setTimeout(() => {
        timedOut = true;
        deadline.abort();
      }, fileReadDeadlineMs);
      const combined = AbortSignal.any([signal, deadline.signal]);

      let opened: WorktreeReadFileResult;
      try {
        opened = await source.readFile(managed.resolved, checked.path, {
          rootHandle,
          revision: managed.info.revision,
          maxBytes: readOptions.maxBytes,
          purpose: readOptions.purpose,
          signal: combined,
        });
      } catch (error) {
        clearTimeout(timer);
        if (timedOut) throw new FilesServiceError("timeout", "Operation timed out.");
        if (signal.aborted) throw new FilesServiceError("cancelled", "Operation cancelled.");
        if (error instanceof FilesServiceError) throw error;
        throw new FilesServiceError("internal_error", "Unexpected server error.");
      }

      // Keep the deadline timer active while chunks stream, clearing it as soon as iteration finishes or aborts.
      async function* boundedChunks(): AsyncIterable<Uint8Array> {
        try {
          for await (const chunk of opened.chunks) {
            if (timedOut) throw new FilesServiceError("timeout", "Operation timed out.");
            if (signal.aborted) throw new FilesServiceError("cancelled", "Operation cancelled.");
            yield chunk;
          }
        } catch (error) {
          if (timedOut) throw new FilesServiceError("timeout", "Operation timed out.");
          if (signal.aborted) throw new FilesServiceError("cancelled", "Operation cancelled.");
          if (error instanceof FilesServiceError) throw error;
          throw new FilesServiceError("internal_error", "Unexpected server error.");
        } finally {
          clearTimeout(timer);
        }
      }

      return {
        meta: opened.meta,
        partial: opened.partial,
        chunks: boundedChunks(),
      };
    },

    async readDiff(rootHandle, relativePath, signal): Promise<WorktreeDiffResult> {
      const checked = validateRelativePath(relativePath);
      if (!checked.ok || checked.path === "") {
        throw new FilesServiceError(
          checked.ok ? "not_file" : "invalid_path",
          checked.ok ? "Path is a directory." : checked.reason,
        );
      }
      const managed = rootsByHandle.get(rootHandle);
      if (!managed) {
        throw new FilesServiceError("root_not_found", "Unknown Files root handle.");
      }
      if (managed.scopedFilePath !== undefined && checked.path !== managed.scopedFilePath) {
        throw new FilesServiceError("outside_root", "File path is outside the scoped file root.");
      }
      const source = resolveSourceForRoot(managed.resolved);
      if (!source.readDiff) {
        throw new FilesServiceError("unavailable", "Diff is not available on this source.");
      }
      return runWithDeadline(signal, fileDiffDeadlineMs, async (opSignal) => {
        if (!source.readDiff) {
          throw new FilesServiceError("unavailable", "Diff is not available on this source.");
        }
        return source.readDiff(managed.resolved, checked.path, {
          rootHandle,
          revision: managed.info.revision,
          signal: opSignal,
        });
      });
    },

    getRoot(rootHandle): ManagedFilesRoot | undefined {
      return rootsByHandle.get(rootHandle);
    },
  };
}

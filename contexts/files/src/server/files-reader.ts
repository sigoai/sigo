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
} from "../contract.ts";
import {
  openRoot,
  openRootForFile,
  openRootForSpace,
  resolveTerminalPath,
} from "./files-reader-open.ts";
import { runWithDeadline } from "./files-reader-paths.ts";
import { createFilesReaderRegistry, resolveSourceForRoot } from "./files-reader-registry.ts";
import type {
  FilesDirListResult,
  FilesReader,
  FilesReaderOptions,
  ManagedFilesRoot,
} from "./files-reader-types.ts";
import {
  FilesServiceError,
  type WorktreeDiffResult,
  type WorktreeReadFileResult,
} from "./worktree-source.ts";

export type {
  AuthorizeFilePanePath,
  FilePanePathAuthorization,
  FileTargetLocation,
  FilesDirListResult,
  FilesReader,
  FilesReaderOptions,
  FilesReadFileOptions,
  FilesRootForFileResult,
  FilesRootOpenFileTarget,
  FilesRootOpenSpaceTarget,
  FilesTerminalResolveResult,
  ManagedFilesRoot,
  ResolveFileTarget,
  ResolveSpaceLocation,
  ResolveTerminalLocation,
  TerminalLocation,
} from "./files-reader-types.ts";

// Application service enforcing opaque Files root handles, path safety, limits, and server deadlines (ADR-0038).

export function createFilesReader(options: FilesReaderOptions): FilesReader {
  const maxEntries = options.maxDirEntries ?? FILES_DIR_LIST_MAX_ENTRIES;
  const maxChainDepth = options.maxChainDepth ?? FILES_DIR_LIST_MAX_CHAIN_DEPTH;
  const rootOpenDeadlineMs = options.rootOpenDeadlineMs ?? FILES_ROOT_OPEN_DEADLINE_MS;
  const terminalResolveDeadlineMs =
    options.terminalResolveDeadlineMs ?? FILES_TERMINAL_RESOLVE_DEADLINE_MS;
  const dirListDeadlineMs = options.dirListDeadlineMs ?? FILES_DIR_LIST_DEADLINE_MS;
  const fileReadDeadlineMs = options.fileReadDeadlineMs ?? FILES_FILE_READ_DEADLINE_MS;
  const fileDiffDeadlineMs = options.fileDiffDeadlineMs ?? FILES_DIFF_DEADLINE_MS;
  const registry = createFilesReaderRegistry(options);

  return {
    openRoot(reference, signal) {
      return openRoot(registry, reference, signal, rootOpenDeadlineMs);
    },

    openRootForFile(
      target,
      signal,
    ): Promise<Awaited<ReturnType<NonNullable<FilesReader["openRootForFile"]>>>> {
      return openRootForFile(registry, target, signal, rootOpenDeadlineMs);
    },

    openRootForSpace(
      target,
      signal,
    ): Promise<Awaited<ReturnType<NonNullable<FilesReader["openRootForSpace"]>>>> {
      return openRootForSpace(registry, target, signal, rootOpenDeadlineMs);
    },

    resolveTerminalPath(reference, target, mode, signal) {
      return resolveTerminalPath(
        registry,
        reference,
        target,
        mode,
        signal,
        terminalResolveDeadlineMs,
      );
    },
    async listDir(rootHandle, relativePath, signal): Promise<FilesDirListResult> {
      const checked = validateRelativePath(relativePath);
      if (!checked.ok) {
        throw new FilesServiceError("invalid_path", checked.reason);
      }
      const managed = registry.rootsByHandle.get(rootHandle);
      if (!managed) {
        throw new FilesServiceError("root_not_found", "Unknown Files root handle.");
      }
      if (managed.scopedFilePath !== undefined) {
        throw new FilesServiceError(
          "outside_root",
          "Directory listing is not allowed for a single-file root.",
        );
      }
      const source = resolveSourceForRoot(registry, managed.resolved);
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
      const managed = registry.rootsByHandle.get(rootHandle);
      if (!managed) {
        throw new FilesServiceError("root_not_found", "Unknown Files root handle.");
      }
      if (managed.scopedFilePath !== undefined && checked.path !== managed.scopedFilePath) {
        throw new FilesServiceError("outside_root", "File path is outside the scoped file root.");
      }
      const source = resolveSourceForRoot(registry, managed.resolved);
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
      const managed = registry.rootsByHandle.get(rootHandle);
      if (!managed) {
        throw new FilesServiceError("root_not_found", "Unknown Files root handle.");
      }
      if (managed.scopedFilePath !== undefined && checked.path !== managed.scopedFilePath) {
        throw new FilesServiceError("outside_root", "File path is outside the scoped file root.");
      }
      const source = resolveSourceForRoot(registry, managed.resolved);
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
      return registry.rootsByHandle.get(rootHandle);
    },
  };
}

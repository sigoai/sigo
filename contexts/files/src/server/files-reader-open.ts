import type { TerminalReference } from "@sigo/terminals/contract";

import type {
  FilesRootInfo,
  FilesTerminalPathTarget,
  FilesTerminalResolveMode,
} from "../contract.ts";
import {
  isValidAbsolutePath,
  resolveLocalCanonicalFilePath,
  runWithDeadline,
  remotePosixRelative,
  splitParentDir,
  toPosixRelative,
} from "./files-reader-paths.ts";
import {
  findOpenRootContainingFile,
  openScopedTerminalFileRoot,
  registerResolvedRoot,
  registerScopedFileRoot,
  selectSourceForLocation,
  type FilesReaderRegistry,
} from "./files-reader-registry.ts";
import type {
  FilesRootForFileResult,
  FilesRootOpenFileTarget,
  FilesRootOpenSpaceTarget,
  FilesTerminalResolveResult,
} from "./files-reader-types.ts";
import { resolveLocalTerminalPath, resolveRemoteTerminalPath } from "./terminal-path-resolver.ts";
import { FilesServiceError } from "./worktree-source.ts";

// Root opening and terminal path resolution for the Files reader (ADR-0038, SIGO-429, SIGO-432, SIGO-606).

export async function openRoot(
  registry: FilesReaderRegistry,
  reference: TerminalReference,
  signal: AbortSignal,
  deadlineMs: number,
): Promise<FilesRootInfo> {
  return runWithDeadline(signal, deadlineMs, async (opSignal) => {
    const location = await registry.options.resolveTerminal(reference, opSignal);
    if (!location) {
      throw new FilesServiceError("terminal_not_found", "Terminal could not be found.");
    }
    const targetSource = selectSourceForLocation(registry, location);
    const resolved = await targetSource.resolveRoot(location.cwd, opSignal);
    return registerResolvedRoot(registry, resolved);
  });
}

export async function openRootForFile(
  registry: FilesReaderRegistry,
  target: FilesRootOpenFileTarget,
  signal: AbortSignal,
  deadlineMs: number,
): Promise<FilesRootForFileResult> {
  if (!isValidAbsolutePath(target.path)) {
    throw new FilesServiceError("invalid_path", "Expected an absolute file path.");
  }
  return runWithDeadline(signal, deadlineMs, async (opSignal) => {
    const location = registry.options.resolveFileTarget
      ? await registry.options.resolveFileTarget(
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
      const existing = findOpenRootContainingFile(registry, location, canonicalFilePath);
      if (existing) return existing;
    }

    // Fail closed unless the server explicitly authorizes this path as an active LayoutSnapshot file pane
    // or inside an authorized terminal root on the target core.
    const authorization = registry.options.authorizeFilePanePath
      ? await registry.options.authorizeFilePanePath(target, opSignal)
      : undefined;
    if (!authorization) {
      throw new FilesServiceError(
        "outside_root",
        "File path is not inside an authorized Files root or layout File pane.",
      );
    }

    const targetSource = selectSourceForLocation(registry, location);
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
        ? registerScopedFileRoot(registry, resolved, relativePath)
        : registerResolvedRoot(registry, resolved);
    return { root, relativePath };
  });
}

export async function openRootForSpace(
  registry: FilesReaderRegistry,
  target: FilesRootOpenSpaceTarget,
  signal: AbortSignal,
  deadlineMs: number,
): Promise<FilesRootInfo> {
  return runWithDeadline(signal, deadlineMs, async (opSignal) => {
    const location = registry.options.resolveSpace
      ? await registry.options.resolveSpace(target, opSignal)
      : undefined;
    if (!location) {
      throw new FilesServiceError("root_not_found", "Space folder could not be found.");
    }
    const targetSource = selectSourceForLocation(registry, location);
    const resolved = await targetSource.resolveRoot(location.cwd, opSignal);
    return registerResolvedRoot(registry, resolved);
  });
}

export async function resolveTerminalPath(
  registry: FilesReaderRegistry,
  reference: TerminalReference,
  target: FilesTerminalPathTarget,
  mode: FilesTerminalResolveMode,
  signal: AbortSignal,
  deadlineMs: number,
): Promise<FilesTerminalResolveResult> {
  return runWithDeadline(signal, deadlineMs, async (opSignal) => {
    const location = await registry.options.resolveTerminal(reference, opSignal);
    if (!location) {
      throw new FilesServiceError("terminal_not_found", "Terminal could not be found.");
    }

    let resolvedEntry;
    if (location.isRemoteMachine) {
      const machine = location.machineId
        ? await registry.options.resolveMachine?.(location.machineId, opSignal)
        : undefined;
      if (!machine || machine.state !== "connected") {
        throw new FilesServiceError("unavailable", "Remote machine is disconnected.");
      }
      const timeoutSeconds = Math.max(1, Math.ceil(deadlineMs / 1000));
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
    const existing = findOpenRootContainingFile(registry, location, resolvedFile);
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
      const targetSource = selectSourceForLocation(registry, location);
      const termRoot = await targetSource.resolveRoot(location.cwd, opSignal);
      const rel = location.isRemoteMachine
        ? remotePosixRelative(termRoot.rootPath, resolvedFile)
        : toPosixRelative(termRoot.rootPath, resolvedFile);
      if (rel) {
        return {
          found: true,
          root: registerResolvedRoot(registry, termRoot),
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
    const scoped = openScopedTerminalFileRoot(registry, location, resolvedFile);
    return scoped
      ? { found: true, root: scoped.root, relativePath: scoped.relativePath, ...literalFlag }
      : { found: false };
  });
}

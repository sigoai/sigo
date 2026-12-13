import { randomUUID } from "node:crypto";

import { validateRelativePath, type FilesRootInfo } from "../contract.ts";
import { splitParentDir, remotePosixRelative, toPosixRelative } from "./files-reader-paths.ts";
import type {
  FileTargetLocation,
  FilesReaderOptions,
  FilesRootForFileResult,
  ManagedFilesRoot,
  TerminalLocation,
} from "./files-reader-types.ts";
import { isWindowsRemotePath } from "./machine-worktree-source.ts";
import {
  canonicalWorktreeRootKey,
  FilesServiceError,
  type ResolvedWorktreeRoot,
  type WorktreeSource,
} from "./worktree-source.ts";

// Opaque Files root handle registry and source selection (ADR-0038).

export interface FilesReaderRegistry {
  readonly options: FilesReaderOptions;
  readonly rootsByHandle: Map<string, ManagedFilesRoot>;
  readonly handlesByCanonicalPath: Map<string, string>;
  readonly scopedHandlesByKey: Map<string, string>;
}

export function createFilesReaderRegistry(options: FilesReaderOptions): FilesReaderRegistry {
  return {
    options,
    rootsByHandle: new Map(),
    handlesByCanonicalPath: new Map(),
    scopedHandlesByKey: new Map(),
  };
}

export function resolveSourceForRoot(
  registry: FilesReaderRegistry,
  root: ResolvedWorktreeRoot,
): WorktreeSource {
  if (!root.isRemoteMachine) return registry.options.source;
  const machineSource = root.machineId
    ? registry.options.resolveMachineSource?.(root.machineId)
    : undefined;
  if (!machineSource) {
    throw new FilesServiceError("remote_machine_unsupported", "Not available on remote machines");
  }
  return machineSource;
}

export function registerResolvedRoot(
  registry: FilesReaderRegistry,
  resolved: ResolvedWorktreeRoot,
): FilesRootInfo {
  const canonicalKey = canonicalWorktreeRootKey(resolved);
  const existingHandle = registry.handlesByCanonicalPath.get(canonicalKey);
  if (existingHandle) {
    const existing = registry.rootsByHandle.get(existingHandle);
    if (existing) {
      const updatedInfo: FilesRootInfo = {
        ...existing.info,
        name: resolved.name,
        kind: resolved.kind,
        branch: resolved.branch,
        isRemoteMachine: resolved.isRemoteMachine,
        rootPath: resolved.rootPath,
      };
      registry.rootsByHandle.set(existingHandle, { info: updatedInfo, resolved });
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
  registry.rootsByHandle.set(handle, { info, resolved });
  registry.handlesByCanonicalPath.set(canonicalKey, handle);
  return info;
}

export function registerScopedFileRoot(
  registry: FilesReaderRegistry,
  resolved: ResolvedWorktreeRoot,
  scopedFilePath: string,
): FilesRootInfo {
  const scopedKey = `${canonicalWorktreeRootKey(resolved)}\0${scopedFilePath}`;
  const existingHandle = registry.scopedHandlesByKey.get(scopedKey);
  if (existingHandle) {
    const existing = registry.rootsByHandle.get(existingHandle);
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
  registry.rootsByHandle.set(handle, { info, resolved, scopedFilePath });
  registry.scopedHandlesByKey.set(scopedKey, handle);
  return info;
}

export function findOpenRootContainingFile(
  registry: FilesReaderRegistry,
  location: FileTargetLocation,
  filePath: string,
): FilesRootForFileResult | undefined {
  let best:
    | { readonly root: FilesRootInfo; readonly relativePath: string; readonly rootLen: number }
    | undefined;
  for (const managed of registry.rootsByHandle.values()) {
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

export function selectSourceForLocation(
  registry: FilesReaderRegistry,
  location: FileTargetLocation,
): WorktreeSource {
  if (!location.isRemoteMachine) return registry.options.source;
  const machineSource = location.machineId
    ? registry.options.resolveMachineSource?.(location.machineId)
    : undefined;
  if (!machineSource) {
    throw new FilesServiceError("remote_machine_unsupported", "Not available on remote machines");
  }
  return machineSource;
}

export function openScopedTerminalFileRoot(
  registry: FilesReaderRegistry,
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
    root: registerScopedFileRoot(registry, scopedRoot, checkedName.path),
    relativePath: checkedName.path,
  };
}

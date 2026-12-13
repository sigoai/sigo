import type { FilesDirEntry, FilesRootInfo } from "../contract.ts";
import { buildChangesIndex, emptyChangesIndex } from "./files-changes-projection.ts";
import { buildFilesRootSnapshot, type FilesRootSnapshot } from "./files-snapshot-cache.ts";
import { captureSavedBeforeFilter } from "./files-tree-model-flatten.ts";
import { emit } from "./files-tree-model-snapshot.ts";
import type {
  DirectoryLoadState,
  ExportRootSnapshotOptions,
  FilesRootDisplayMeta,
  FilesTreeModelContext,
  HydrateRootSnapshotOptions,
  SetFocusedRootOptions,
} from "./files-tree-model-types.ts";

// Files tree root focusing, pinning, snapshots, and environment teardown (ADR-0039, SIGO-420).

export function setFocusedRoot(
  ctx: FilesTreeModelContext,
  rootKey: string,
  root: FilesRootInfo,
  meta?: FilesRootDisplayMeta,
  options?: SetFocusedRootOptions,
): void {
  ctx.followedRootKey = rootKey;
  ctx.pendingRootKey = null;
  ctx.pendingMeta = undefined;
  ctx.rootError = null;
  const existing = ctx.roots.get(rootKey);
  const preserveKey = options?.preserveFromRootKey ?? null;
  const preserved =
    !existing && preserveKey && preserveKey !== rootKey ? ctx.roots.get(preserveKey) : undefined;
  if (existing) {
    existing.info = root;
    if (meta) {
      existing.computerName = meta.computerName;
      existing.isRemoteComputer = Boolean(meta.isRemoteComputer);
    }
  } else if (preserved) {
    ctx.roots.set(rootKey, {
      info: root,
      computerName: meta?.computerName ?? preserved.computerName,
      isRemoteComputer: meta ? Boolean(meta.isRemoteComputer) : preserved.isRemoteComputer,
      expanded: new Set(preserved.expanded),
      changedCollapsed: new Set(preserved.changedCollapsed),
      filterCollapsed: new Set(preserved.filterCollapsed),
      savedBeforeFilter: preserved.savedBeforeFilter,
      selectedPath: preserved.selectedPath,
      focusedPath: preserved.focusedPath,
      scrollOffset: preserved.scrollOffset,
      filterScrollOffset: preserved.filterScrollOffset,
      directories: new Map(preserved.directories),
      changes: preserved.changes,
      changesIndex: preserved.changesIndex,
      agentWrites: new Map(preserved.agentWrites),
      filterEntries: preserved.filterEntries,
      filterResultQuery: preserved.filterResultQuery,
      filterLoading: preserved.filterLoading,
      filterError: preserved.filterError,
      filterTotalMatches: preserved.filterTotalMatches,
      filterTruncated: preserved.filterTruncated,
    });
    if (preserveKey) {
      ctx.roots.delete(preserveKey);
      if (ctx.activeRootKey === preserveKey) {
        ctx.activeRootKey = rootKey;
      }
    }
  } else {
    ctx.roots.set(rootKey, {
      info: root,
      computerName: meta?.computerName,
      isRemoteComputer: Boolean(meta?.isRemoteComputer),
      expanded: new Set(),
      changedCollapsed: new Set(),
      filterCollapsed: new Set(),
      savedBeforeFilter: null,
      selectedPath: null,
      focusedPath: null,
      scrollOffset: 0,
      filterScrollOffset: 0,
      directories: new Map(),
      changes: null,
      changesIndex: emptyChangesIndex(),
      agentWrites: new Map(),
      filterEntries: [],
      filterResultQuery: null,
      filterLoading: false,
      filterError: null,
      filterTotalMatches: 0,
      filterTruncated: false,
    });
  }
  if (!ctx.pinned || ctx.activeRootKey === null) {
    const changedRoot = ctx.activeRootKey !== rootKey;
    ctx.activeRootKey = rootKey;
    if (changedRoot) {
      ctx.scrollRestoreVersion += 1;
      const nextState = ctx.roots.get(rootKey);
      if (ctx.filterOpen && nextState) {
        captureSavedBeforeFilter(nextState);
      }
    }
  }
  emit(ctx);
}

export function setRootPending(
  ctx: FilesTreeModelContext,
  rootKey: string,
  meta?: FilesRootDisplayMeta,
): void {
  if (ctx.pinned && ctx.activeRootKey !== null) return;
  ctx.pendingRootKey = rootKey;
  ctx.pendingMeta = meta;
  ctx.rootError = null;
  if (!ctx.roots.has(rootKey)) {
    ctx.activeRootKey = null;
  } else {
    ctx.activeRootKey = rootKey;
  }
  emit(ctx);
}

export function setRootError(ctx: FilesTreeModelContext, message: string | null): void {
  ctx.rootError = message;
  if (message !== null) ctx.pendingRootKey = null;
  emit(ctx);
}

export function setOffline(ctx: FilesTreeModelContext, nextOffline: boolean): void {
  if (ctx.offline === nextOffline) return;
  ctx.offline = nextOffline;
  emit(ctx);
}

export function exportRootSnapshot(
  ctx: FilesTreeModelContext,
  rootKey: string,
  options: ExportRootSnapshotOptions,
): FilesRootSnapshot | null {
  const state = ctx.roots.get(rootKey);
  if (!state) return null;
  const directories: {
    readonly path: string;
    readonly entries: readonly FilesDirEntry[];
    readonly truncated: boolean;
  }[] = [];
  for (const [dirPath, dirState] of state.directories) {
    if (dirState.status === "loaded") {
      directories.push({
        path: dirPath,
        entries: dirState.entries,
        truncated: dirState.truncated,
      });
    }
  }
  if (directories.length === 0) return null;
  const savedAt = options.now ?? Date.now();
  return buildFilesRootSnapshot({
    rootKey,
    environmentId: options.environmentId,
    terminalKey: options.terminalKey,
    root: state.info,
    computerName: state.computerName,
    isRemoteComputer: state.isRemoteComputer,
    directories,
    expandedPaths: Array.from(state.expanded),
    changes: state.changes,
    savedAt,
    accessedAt: savedAt,
    maxRows: options.maxRows,
  });
}

export function hydrateRootSnapshot(
  ctx: FilesTreeModelContext,
  snapshot: FilesRootSnapshot,
  options?: HydrateRootSnapshotOptions,
): void {
  ctx.directoryVersion += 1;
  const directories = new Map<string, DirectoryLoadState>();
  for (const dir of snapshot.directories) {
    directories.set(dir.path, {
      status: "loaded",
      entries: dir.entries,
      truncated: dir.truncated,
    });
  }
  const rootDir = directories.get("");
  const firstPath =
    rootDir && rootDir.status === "loaded" ? (rootDir.entries[0]?.path ?? null) : null;
  ctx.roots.set(snapshot.rootKey, {
    info: snapshot.root,
    computerName: snapshot.computerName,
    isRemoteComputer: snapshot.isRemoteComputer,
    expanded: new Set(snapshot.expandedPaths),
    changedCollapsed: new Set(),
    filterCollapsed: new Set(),
    savedBeforeFilter: null,
    selectedPath: null,
    focusedPath: firstPath,
    scrollOffset: 0,
    filterScrollOffset: 0,
    directories,
    changes: snapshot.changes,
    changesIndex: snapshot.changes
      ? buildChangesIndex(snapshot.changes.entries)
      : emptyChangesIndex(),
    agentWrites: new Map(),
    filterEntries: [],
    filterResultQuery: null,
    filterLoading: false,
    filterError: null,
    filterTotalMatches: 0,
    filterTruncated: false,
  });
  ctx.pendingRootKey = null;
  ctx.pendingMeta = undefined;
  ctx.rootError = null;
  const activate = options?.activate ?? true;
  if (activate && (!ctx.pinned || ctx.activeRootKey === null)) {
    ctx.activeRootKey = snapshot.rootKey;
  }
  emit(ctx);
}

export function clearEnvironment(ctx: FilesTreeModelContext, environmentId: string): void {
  const prefix = `${environmentId}:`;
  let changed = false;
  for (const key of Array.from(ctx.roots.keys())) {
    if (key.startsWith(prefix)) {
      ctx.roots.delete(key);
      changed = true;
    }
  }
  if (ctx.activeRootKey?.startsWith(prefix)) {
    ctx.activeRootKey = null;
    changed = true;
  }
  if (ctx.followedRootKey?.startsWith(prefix)) {
    ctx.followedRootKey = null;
  }
  if (changed) {
    ctx.pendingRootKey = null;
    ctx.rootError = null;
    emit(ctx);
  }
}

export function togglePin(ctx: FilesTreeModelContext): boolean {
  const next = !ctx.pinned;
  ctx.pinned = next;
  if (!ctx.pinned && ctx.followedRootKey && ctx.roots.has(ctx.followedRootKey)) {
    ctx.activeRootKey = ctx.followedRootKey;
  }
  emit(ctx);
  return ctx.pinned;
}

export function setPinned(ctx: FilesTreeModelContext, nextPinned: boolean): void {
  if (ctx.pinned === nextPinned) return;
  ctx.pinned = nextPinned;
  if (!ctx.pinned && ctx.followedRootKey && ctx.roots.has(ctx.followedRootKey)) {
    ctx.activeRootKey = ctx.followedRootKey;
  }
  emit(ctx);
}

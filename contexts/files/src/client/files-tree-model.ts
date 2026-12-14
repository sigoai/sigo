import { createKeyedStore, createStore } from "@sigo/state";

import * as dirs from "./files-tree-model-dirs.ts";
import * as filter from "./files-tree-model-filter.ts";
import * as nav from "./files-tree-model-navigation.ts";
import * as roots from "./files-tree-model-roots.ts";
import {
  activeState,
  buildSnapshot,
  emit,
  entryRows,
  getSnapshot,
  isFilterNarrowing,
} from "./files-tree-model-snapshot.ts";
import type {
  FilesTreeModel,
  FilesTreeModelContext,
  FilesTreeStoreState,
} from "./files-tree-model-types.ts";

export * from "./files-tree-model-types.ts";

// React-free, platform-agnostic Files tree state model (ADR-0039, SIGO-420):
// owns loaded directory nodes, flattened visible rows (with skeleton placeholders for loading folders),
// merged single-child directory chains, independent expansion/selection/focus/scroll per root,
// pinning, and WAI-ARIA tree keyboard navigation.

export function createFilesTreeModel(): FilesTreeModel {
  const rootsByKey = new Map<string, import("./files-tree-model-types.ts").MutableRootState>();
  const rowStore = createKeyedStore<string, import("./files-tree-model-types.ts").FilesTreeRow>({
    equals: Object.is,
  });

  const base = {
    roots: rootsByKey,
    rowStore,
    activeRootKey: null,
    followedRootKey: null,
    pinned: false,
    offline: false,
    changedOnly: false,
    filterOpen: false,
    filterQuery: "",
    scrollRestoreVersion: 0,
    pendingRootKey: null,
    pendingMeta: undefined,
    rootError: null,
    directoryVersion: 0,
    emit: () => {
      emit(ctx);
    },
    activeState: () => activeState(ctx),
    isFilterNarrowing: () => isFilterNarrowing(ctx),
  };

  const store = createStore<FilesTreeStoreState>(() => ({
    ...buildSnapshot(base),
    rowKeys: [],
    directoryVersion: base.directoryVersion,
  }));

  const ctx: FilesTreeModelContext = {
    ...base,
    store,
    emit: () => {
      emit(ctx);
    },
    activeState: () => activeState(ctx),
    isFilterNarrowing: () => isFilterNarrowing(ctx),
    getSnapshot: () => getSnapshot(ctx),
    entryRows: () => entryRows(ctx),
  };

  return {
    store,
    rows: rowStore,
    setFocusedRoot(rootKey, root, meta, options): void {
      roots.setFocusedRoot(ctx, rootKey, root, meta, options);
    },
    setRootPending(rootKey, meta): void {
      roots.setRootPending(ctx, rootKey, meta);
    },
    setRootError(message): void {
      roots.setRootError(ctx, message);
    },
    setOffline(nextOffline): void {
      roots.setOffline(ctx, nextOffline);
    },
    exportRootSnapshot(rootKey, options): ReturnType<typeof roots.exportRootSnapshot> {
      return roots.exportRootSnapshot(ctx, rootKey, options);
    },
    hydrateRootSnapshot(snapshot, options): void {
      roots.hydrateRootSnapshot(ctx, snapshot, options);
    },
    clearEnvironment(environmentId): void {
      roots.clearEnvironment(ctx, environmentId);
    },
    togglePin(): ReturnType<typeof roots.togglePin> {
      return roots.togglePin(ctx);
    },
    setPinned(nextPinned): void {
      roots.setPinned(ctx, nextPinned);
    },
    markDirLoading(rootKey, dirPath): void {
      dirs.markDirLoading(ctx, rootKey, dirPath);
    },
    setDirLoaded(rootKey, dirPath, entries, truncated): void {
      dirs.setDirLoaded(ctx, rootKey, dirPath, entries, truncated);
    },
    setDirError(rootKey, dirPath, message): void {
      dirs.setDirError(ctx, rootKey, dirPath, message);
    },
    evictDir(rootKey, dirPath): void {
      dirs.evictDir(ctx, rootKey, dirPath);
    },
    getDirState(rootKey, dirPath): ReturnType<typeof dirs.getDirState> {
      return dirs.getDirState(ctx, rootKey, dirPath);
    },
    getLoadedDirs(rootKey): ReturnType<typeof dirs.getLoadedDirs> {
      return dirs.getLoadedDirs(ctx, rootKey);
    },
    getAffectedLoadedDirs(
      rootKey,
      changedDirs,
      overflow,
    ): ReturnType<typeof dirs.getAffectedLoadedDirs> {
      return dirs.getAffectedLoadedDirs(ctx, rootKey, changedDirs, overflow);
    },
    updateRootBranch(rootKey, branch): void {
      dirs.updateRootBranch(ctx, rootKey, branch);
    },
    setRootChanges(rootKey, snapshot): void {
      dirs.setRootChanges(ctx, rootKey, snapshot);
    },
    setRootAgentWrites(rootKey, writes): void {
      dirs.setRootAgentWrites(ctx, rootKey, writes);
    },
    setRootAgentWritesByHandle(rootHandle, writes): void {
      dirs.setRootAgentWritesByHandle(ctx, rootHandle, writes);
    },
    getAgentWriteForHandle(rootHandle, path): ReturnType<typeof dirs.getAgentWriteForHandle> {
      return dirs.getAgentWriteForHandle(ctx, rootHandle, path);
    },
    setChangedOnly(nextChangedOnly): void {
      filter.setChangedOnly(ctx, nextChangedOnly);
    },
    toggleChangedOnly(): ReturnType<typeof filter.toggleChangedOnly> {
      return filter.toggleChangedOnly(ctx);
    },
    openFilter(): void {
      filter.openFilter(ctx);
    },
    closeFilter(): void {
      filter.closeFilter(ctx);
    },
    toggleFilter(): ReturnType<typeof filter.toggleFilter> {
      return filter.toggleFilter(ctx);
    },
    setFilterQuery(query): void {
      filter.setFilterQuery(ctx, query);
    },
    setFilterLoading(rootKey, query): void {
      filter.setFilterLoading(ctx, rootKey, query);
    },
    appendFilterChunk(rootKey, query, chunk): void {
      filter.appendFilterChunk(ctx, rootKey, query, chunk);
    },
    setFilterResult(rootKey, query, result): void {
      filter.setFilterResult(ctx, rootKey, query, result);
    },
    setFilterError(rootKey, query, message): void {
      filter.setFilterError(ctx, rootKey, query, message);
    },
    setExpanded(dirPath, expanded): ReturnType<typeof nav.setExpanded> {
      return nav.setExpanded(ctx, dirPath, expanded);
    },
    toggleExpanded(dirPath): ReturnType<typeof nav.toggleExpanded> {
      return nav.toggleExpanded(ctx, dirPath);
    },
    select(path): void {
      nav.select(ctx, path);
    },
    focus(path): void {
      nav.focus(ctx, path);
    },
    setScrollOffset(offset): void {
      nav.setScrollOffset(ctx, offset);
    },
    moveFocus(direction): ReturnType<typeof nav.moveFocus> {
      return nav.moveFocus(ctx, direction);
    },
    handleRightArrow(): ReturnType<typeof nav.handleRightArrow> {
      return nav.handleRightArrow(ctx);
    },
    handleLeftArrow(): ReturnType<typeof nav.handleLeftArrow> {
      return nav.handleLeftArrow(ctx);
    },
    typeAhead(query): ReturnType<typeof nav.typeAhead> {
      return nav.typeAhead(ctx, query);
    },
    getSnapshot: () => getSnapshot(ctx),

    subscribe: store.subscribe,
  };
}

import type { FilesDirEntry } from "../contract.ts";
import {
  dirContainsChanges,
  mergeDeletedEntriesIntoDir,
  type ChangedOnlyTreeNode,
} from "./files-changes-projection.ts";
import type { FilteredTreeNode } from "./files-filter-projection.ts";
import { appendSkeletons } from "./files-tree-model-types.ts";
import type {
  FilesTreeRow,
  FilesTreeSnapshotSource,
  MutableRootState,
} from "./files-tree-model-types.ts";

// Row flattening for expanded, changed-only, and filtered Files trees (ADR-0039).

export function captureSavedBeforeFilter(state: MutableRootState): void {
  if (!state.savedBeforeFilter) {
    state.savedBeforeFilter = {
      expanded: new Set(state.expanded),
      scrollOffset: state.scrollOffset,
      focusedPath: state.focusedPath,
    };
  }
}

export function restoreSavedAfterFilter(state: MutableRootState): void {
  if (state.savedBeforeFilter) {
    state.expanded = new Set(state.savedBeforeFilter.expanded);
    state.scrollOffset = state.savedBeforeFilter.scrollOffset;
    state.focusedPath = state.savedBeforeFilter.focusedPath;
    state.savedBeforeFilter = null;
  }
  state.filterCollapsed.clear();
  state.filterScrollOffset = 0;
  state.filterEntries = [];
  state.filterResultQuery = null;
  state.filterLoading = false;
  state.filterError = null;
  state.filterTotalMatches = 0;
  state.filterTruncated = false;
}

export function flattenDir(
  ctx: FilesTreeSnapshotSource,
  state: MutableRootState,
  dirPath: string,
  level: number,
  rows: FilesTreeRow[],
): void {
  const dirState = state.directories.get(dirPath);
  if (!dirState || dirState.status === "loading") {
    if (ctx.offline) {
      rows.push({
        kind: "error",
        key: `error:${dirPath}`,
        level,
        parentPath: dirPath,
        message: "Not available while offline",
      });
      return;
    }
    appendSkeletons(rows, dirPath, level);
    return;
  }
  if (dirState.status === "error") {
    rows.push({
      kind: "error",
      key: `error:${dirPath}`,
      level,
      parentPath: dirPath,
      message: dirState.message,
    });
    return;
  }
  const mergedEntries = state.changes
    ? mergeDeletedEntriesIntoDir(dirPath, dirState.entries, state.changes.entries)
    : dirState.entries;
  for (const entry of mergedEntries) {
    const isDir = entry.kind === "dir";
    const expanded = isDir && state.expanded.has(entry.path);
    const childState = isDir ? state.directories.get(entry.path) : undefined;
    const changeStatus = isDir ? undefined : state.changesIndex.byPath.get(entry.path)?.status;
    const agentWrite = !isDir && !ctx.offline ? state.agentWrites.get(entry.path) : undefined;
    const containsChanges = isDir
      ? dirContainsChanges(state.changesIndex, entry.path) || undefined
      : undefined;
    rows.push({
      kind: "entry",
      key: `entry:${entry.path}`,
      entry,
      level,
      expanded,
      selected: state.selectedPath === entry.path,
      focused: state.focusedPath === entry.path,
      loading: expanded && childState?.status === "loading",
      parentPath: dirPath,
      ...(changeStatus ? { changeStatus } : {}),
      ...(containsChanges ? { containsChanges } : {}),
      ...(agentWrite ? { agentWrite } : {}),
    });
    if (expanded) {
      flattenDir(ctx, state, entry.path, level + 1, rows);
    }
  }
  if (dirState.truncated) {
    rows.push({
      kind: "truncated",
      key: `truncated:${dirPath}`,
      level,
      parentPath: dirPath,
      count: dirState.entries.length,
    });
  }
}

export function flattenChangedNodes(
  ctx: FilesTreeSnapshotSource,
  state: MutableRootState,
  nodes: readonly ChangedOnlyTreeNode[],
  parentPath: string,
  level: number,
  rows: FilesTreeRow[],
): void {
  for (const node of nodes) {
    if (node.kind === "dir") {
      const expanded = !state.changedCollapsed.has(node.path);
      const entry: FilesDirEntry = {
        name: node.name,
        path: node.path,
        kind: "dir",
        ...(node.chain ? { chain: node.chain } : {}),
      };
      rows.push({
        kind: "entry",
        key: `entry:${node.path}`,
        entry,
        level,
        expanded,
        selected: state.selectedPath === node.path,
        focused: state.focusedPath === node.path,
        loading: false,
        parentPath,
        containsChanges: true,
      });
      if (expanded) {
        flattenChangedNodes(ctx, state, node.children, node.path, level + 1, rows);
      }
    } else {
      const entry: FilesDirEntry = {
        name: node.name,
        path: node.path,
        kind: "file",
      };
      const agentWrite = !ctx.offline ? state.agentWrites.get(node.path) : undefined;
      rows.push({
        kind: "entry",
        key: `entry:${node.path}`,
        entry,
        level,
        expanded: false,
        selected: state.selectedPath === node.path,
        focused: state.focusedPath === node.path,
        loading: false,
        parentPath,
        changeStatus: node.change.status,
        ...(agentWrite ? { agentWrite } : {}),
      });
    }
  }
}

export function flattenFilteredNodes(
  ctx: FilesTreeSnapshotSource,
  state: MutableRootState,
  nodes: readonly FilteredTreeNode[],
  parentPath: string,
  level: number,
  rows: FilesTreeRow[],
): void {
  for (const node of nodes) {
    if (node.kind === "dir") {
      const expanded = !state.filterCollapsed.has(node.path);
      const entry: FilesDirEntry = {
        name: node.name,
        path: node.path,
        kind: "dir",
        ...(node.chain ? { chain: node.chain } : {}),
      };
      const containsChanges = dirContainsChanges(state.changesIndex, node.path) || undefined;
      rows.push({
        kind: "entry",
        key: `entry:${node.path}`,
        entry,
        level,
        expanded,
        selected: state.selectedPath === node.path,
        focused: state.focusedPath === node.path,
        loading: false,
        parentPath,
        ...(containsChanges ? { containsChanges } : {}),
        ...(node.matchSpans ? { matchSpans: node.matchSpans } : {}),
      });
      if (expanded) {
        flattenFilteredNodes(ctx, state, node.children, node.path, level + 1, rows);
      }
    } else {
      const entry: FilesDirEntry = {
        name: node.name,
        path: node.path,
        kind: node.entryKind,
      };
      const changeStatus = state.changesIndex.byPath.get(node.path)?.status;
      const agentWrite = !ctx.offline ? state.agentWrites.get(node.path) : undefined;
      rows.push({
        kind: "entry",
        key: `entry:${node.path}`,
        entry,
        level,
        expanded: false,
        selected: state.selectedPath === node.path,
        focused: state.focusedPath === node.path,
        loading: false,
        parentPath,
        ...(changeStatus ? { changeStatus } : {}),
        ...(agentWrite ? { agentWrite } : {}),
        ...(node.matchSpans ? { matchSpans: node.matchSpans } : {}),
      });
    }
  }
}

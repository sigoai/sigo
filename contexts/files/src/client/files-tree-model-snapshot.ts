import { buildChangedOnlyTree } from "./files-changes-projection.ts";
import { buildFilteredTree } from "./files-filter-projection.ts";
import {
  flattenChangedNodes,
  flattenDir,
  flattenFilteredNodes,
} from "./files-tree-model-flatten.ts";
import {
  EMPTY_AGENT_WRITES,
  sameList,
  sameTreeRow,
  appendSkeletons,
} from "./files-tree-model-types.ts";
import type {
  FilesTreeModelContext,
  FilesTreeRow,
  FilesTreeSnapshotSource,
  FilesTreeSnapshot,
  MutableRootState,
} from "./files-tree-model-types.ts";

// Files tree snapshot assembly and store emission (ADR-0039, SIGO-420).

export function emit(ctx: FilesTreeModelContext): void {
  const previous = ctx.store.getState();
  const snapshot = buildSnapshot(ctx);
  const rows = snapshot.rows.map((row) => {
    const old = ctx.rowStore.get(row.key);
    return old && sameTreeRow(old, row) ? old : row;
  });
  const unchangedRows = sameList(previous.rows, rows);
  const rowKeys = rows.map((row) => row.key);
  const sameKeys = sameList(previous.rowKeys, rowKeys);
  ctx.rowStore.batch(() => {
    if (!sameKeys) {
      const visibleKeys = new Set(rowKeys);
      for (const key of previous.rowKeys) {
        if (!visibleKeys.has(key)) ctx.rowStore.delete(key);
      }
    }
    if (!unchangedRows) {
      for (const row of rows) ctx.rowStore.set(row.key, row);
    }
    ctx.store.setState(
      {
        ...snapshot,
        directoryVersion: ctx.directoryVersion,
        rows: unchangedRows ? previous.rows : rows,
        rowKeys: sameKeys ? previous.rowKeys : rowKeys,
        expandedPaths:
          previous.expandedPaths.size === snapshot.expandedPaths.size &&
          [...snapshot.expandedPaths].every((path) => previous.expandedPaths.has(path))
            ? previous.expandedPaths
            : snapshot.expandedPaths,
      },
      true,
    );
  });
}

export function activeState(ctx: FilesTreeModelContext): MutableRootState | undefined {
  return ctx.activeRootKey ? ctx.roots.get(ctx.activeRootKey) : undefined;
}

export function isFilterNarrowing(ctx: FilesTreeModelContext): boolean {
  return ctx.filterOpen && ctx.filterQuery.trim().length > 0;
}

export function buildSnapshot(ctx: FilesTreeSnapshotSource): FilesTreeSnapshot {
  const state = ctx.activeRootKey ? ctx.roots.get(ctx.activeRootKey) : undefined;
  if (!state) {
    const rows: FilesTreeRow[] = [];
    if (ctx.pendingRootKey && !ctx.rootError && !ctx.offline) {
      appendSkeletons(rows, "", 1);
    }
    return {
      activeRootKey: ctx.activeRootKey,
      activeRoot: null,
      computerName: ctx.pendingMeta?.computerName,
      isRemoteComputer: Boolean(ctx.pendingMeta?.isRemoteComputer),
      pinned: ctx.pinned,
      offline: ctx.offline,
      rootLoading: !ctx.offline && ctx.pendingRootKey !== null && ctx.rootError === null,
      rootError: ctx.rootError,
      selectedPath: null,
      focusedPath: null,
      scrollOffset: 0,
      scrollRestoreVersion: ctx.scrollRestoreVersion,
      expandedPaths: new Set(),
      changedOnly: ctx.changedOnly,
      changes: null,
      agentWrites: EMPTY_AGENT_WRITES,
      filterOpen: ctx.filterOpen,
      filterQuery: ctx.filterQuery,
      filterLoading: false,
      filterError: null,
      filterTotalMatches: 0,
      filterTruncated: false,
      filterMatchCount: 0,
      rows,
    };
  }

  const rows: FilesTreeRow[] = [];
  const narrowing = ctx.filterOpen && ctx.filterQuery.trim().length > 0;
  let filterMatchCount = 0;
  let filterTotalMatches = 0;
  let filterTruncated = false;

  if (narrowing) {
    const effectiveEntries = ctx.changedOnly
      ? state.filterEntries.filter((item) => state.changesIndex.byPath.has(item.path))
      : state.filterEntries;
    filterMatchCount = effectiveEntries.length;
    filterTotalMatches = ctx.changedOnly ? effectiveEntries.length : state.filterTotalMatches;
    filterTruncated = ctx.changedOnly ? false : state.filterTruncated;

    if (state.filterError) {
      rows.push({
        kind: "error",
        key: "error:filter",
        level: 1,
        parentPath: "",
        message: state.filterError,
      });
    } else if (state.filterLoading && effectiveEntries.length === 0) {
      appendSkeletons(rows, "filter", 1);
    } else {
      const tree = buildFilteredTree(effectiveEntries);
      flattenFilteredNodes(ctx, state, tree, "", 1, rows);
      if (filterTruncated) {
        rows.push({
          kind: "truncated",
          key: "truncated:filter",
          level: 1,
          parentPath: "",
          count: effectiveEntries.length,
          total: filterTotalMatches,
          reason: "search",
        });
      }
    }
  } else if (ctx.changedOnly) {
    if (state.changes) {
      const tree = buildChangedOnlyTree(state.changes.entries);
      flattenChangedNodes(ctx, state, tree, "", 1, rows);
    } else if (state.info.kind === "git" && !ctx.offline) {
      appendSkeletons(rows, "", 1);
    }
  } else {
    flattenDir(ctx, state, "", 1, rows);
  }
  const rootDirState = state.directories.get("");

  return {
    activeRootKey: ctx.activeRootKey,
    activeRoot: state.info,
    computerName: state.computerName,
    isRemoteComputer: state.isRemoteComputer,
    pinned: ctx.pinned,
    offline: ctx.offline,
    rootLoading:
      ctx.offline || narrowing
        ? false
        : ctx.changedOnly
          ? state.changes === null && state.info.kind === "git"
          : rootDirState?.status === "loading",
    rootError: ctx.rootError,
    selectedPath: state.selectedPath,
    focusedPath: state.focusedPath,
    scrollOffset: narrowing ? state.filterScrollOffset : state.scrollOffset,
    scrollRestoreVersion: ctx.scrollRestoreVersion,
    expandedPaths: new Set(state.expanded),
    changedOnly: ctx.changedOnly,
    changes: state.changes,
    agentWrites: ctx.offline ? EMPTY_AGENT_WRITES : new Map(state.agentWrites),
    filterOpen: ctx.filterOpen,
    filterQuery: ctx.filterQuery,
    filterLoading: narrowing ? state.filterLoading : false,
    filterError: narrowing ? state.filterError : null,
    filterTotalMatches,
    filterTruncated,
    filterMatchCount,
    rows,
  };
}

export function getSnapshot(ctx: FilesTreeModelContext): FilesTreeSnapshot {
  return ctx.store.getState();
}

export function entryRows(
  ctx: FilesTreeModelContext,
): readonly Extract<FilesTreeRow, { kind: "entry" }>[] {
  return getSnapshot(ctx).rows.filter(
    (row): row is Extract<FilesTreeRow, { kind: "entry" }> => row.kind === "entry",
  );
}

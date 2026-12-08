import { createKeyedStore, createStore, type KeyedStore, type StoreApi } from "@sigo/state";

import type {
  FilesAgentWrite,
  FilesChangesSnapshot,
  FilesChangeStatus,
  FilesDirEntry,
  FilesRootInfo,
  FilesSearchEntry,
  FilesSearchMatchSpan,
} from "../contract.ts";
import {
  buildChangedOnlyTree,
  buildChangesIndex,
  dirContainsChanges,
  emptyChangesIndex,
  mergeDeletedEntriesIntoDir,
  type ChangedOnlyTreeNode,
  type FilesChangesIndex,
} from "./files-changes-projection.ts";
import { buildFilteredTree, type FilteredTreeNode } from "./files-filter-projection.ts";
import { buildFilesRootSnapshot, type FilesRootSnapshot } from "./files-snapshot-cache.ts";

// React-free, platform-agnostic Files tree state model (ADR-0039, SIGO-420):
// owns loaded directory nodes, flattened visible rows (with skeleton placeholders for loading folders),
// merged single-child directory chains, independent expansion/selection/focus/scroll per root,
// pinning, and WAI-ARIA tree keyboard navigation.

export type DirectoryLoadState =
  | { readonly status: "loading" }
  | {
      readonly status: "loaded";
      readonly entries: readonly FilesDirEntry[];
      readonly truncated: boolean;
    }
  | { readonly status: "error"; readonly message: string };

export interface FilesRootDisplayMeta {
  readonly computerName?: string | undefined;
  readonly isRemoteComputer?: boolean | undefined;
}

export type FilesTreeRow =
  | {
      readonly kind: "entry";
      readonly key: string;
      readonly entry: FilesDirEntry;
      readonly level: number;
      readonly expanded: boolean;
      readonly selected: boolean;
      readonly focused: boolean;
      readonly loading: boolean;
      readonly parentPath: string;
      readonly changeStatus?: FilesChangeStatus | undefined;
      readonly containsChanges?: boolean | undefined;
      readonly agentWrite?: FilesAgentWrite | undefined;
      readonly matchSpans?: readonly FilesSearchMatchSpan[] | undefined;
    }
  | {
      readonly kind: "skeleton";
      readonly key: string;
      readonly level: number;
      readonly width: number;
      readonly parentPath: string;
    }
  | {
      readonly kind: "truncated";
      readonly key: string;
      readonly level: number;
      readonly parentPath: string;
      readonly count: number;
      readonly total?: number | undefined;
      readonly reason?: "dir" | "search" | undefined;
    }
  | {
      readonly kind: "error";
      readonly key: string;
      readonly level: number;
      readonly parentPath: string;
      readonly message: string;
    };

export interface FilesTreeSnapshot {
  readonly activeRootKey: string | null;
  readonly activeRoot: FilesRootInfo | null;
  readonly computerName: string | undefined;
  readonly isRemoteComputer: boolean;
  readonly pinned: boolean;
  readonly offline: boolean;
  readonly rootLoading: boolean;
  readonly rootError: string | null;
  readonly selectedPath: string | null;
  readonly focusedPath: string | null;
  readonly scrollOffset: number;
  readonly scrollRestoreVersion: number;
  readonly expandedPaths: ReadonlySet<string>;
  readonly changedOnly: boolean;
  readonly changes: FilesChangesSnapshot | null;
  readonly agentWrites: ReadonlyMap<string, FilesAgentWrite>;
  readonly filterOpen: boolean;
  readonly filterQuery: string;
  readonly filterLoading: boolean;
  readonly filterError: string | null;
  readonly filterTotalMatches: number;
  readonly filterTruncated: boolean;
  readonly filterMatchCount: number;
  readonly rows: readonly FilesTreeRow[];
}

export interface SetFocusedRootOptions {
  readonly preserveFromRootKey?: string | null | undefined;
}

export interface ExportRootSnapshotOptions {
  readonly environmentId: string;
  readonly terminalKey?: string | undefined;
  readonly now?: number | undefined;
  readonly maxRows?: number | undefined;
}

export interface HydrateRootSnapshotOptions {
  readonly activate?: boolean | undefined;
}

export interface FilesFilterResultInput {
  readonly entries: readonly FilesSearchEntry[];
  readonly totalMatches: number;
  readonly truncated: boolean;
}

export type FilesArrowOutcome =
  | {
      readonly action: "expand" | "collapse" | "focus-child" | "focus-parent";
      readonly path: string;
    }
  | { readonly action: "none"; readonly path: null };

interface SavedFilterViewState {
  readonly expanded: ReadonlySet<string>;
  readonly scrollOffset: number;
  readonly focusedPath: string | null;
}

interface MutableRootState {
  info: FilesRootInfo;
  computerName: string | undefined;
  isRemoteComputer: boolean;
  expanded: Set<string>;
  changedCollapsed: Set<string>;
  filterCollapsed: Set<string>;
  savedBeforeFilter: SavedFilterViewState | null;
  selectedPath: string | null;
  focusedPath: string | null;
  scrollOffset: number;
  filterScrollOffset: number;
  directories: Map<string, DirectoryLoadState>;
  changes: FilesChangesSnapshot | null;
  changesIndex: FilesChangesIndex;
  agentWrites: Map<string, FilesAgentWrite>;
  filterEntries: FilesSearchEntry[];
  filterResultQuery: string | null;
  filterLoading: boolean;
  filterError: string | null;
  filterTotalMatches: number;
  filterTruncated: boolean;
}

/** Widths matching DeskFiles.dc.html `files=loading` skeleton bars. */
const SKELETON_WIDTHS: readonly number[] = [96, 132, 74];
const EMPTY_AGENT_WRITES: ReadonlyMap<string, FilesAgentWrite> = new Map();

function sameAgentWrite(left: FilesAgentWrite | undefined, right: FilesAgentWrite): boolean {
  return (
    left?.path === right.path &&
    left.agentName === right.agentName &&
    left.updatedAt === right.updatedAt &&
    left.expiresAt === right.expiresAt
  );
}

function indexAgentWrites(
  previous: ReadonlyMap<string, FilesAgentWrite>,
  writes: readonly FilesAgentWrite[],
): Map<string, FilesAgentWrite> {
  return new Map(
    writes.map((write) => {
      const old = previous.get(write.path);
      return [write.path, old && sameAgentWrite(old, write) ? old : write];
    }),
  );
}

function sameAgentWrites(
  prev: ReadonlyMap<string, FilesAgentWrite>,
  next: readonly FilesAgentWrite[],
): boolean {
  if (prev.size !== next.length) return false;
  return next.every((item) => sameAgentWrite(prev.get(item.path), item));
}

function appendSkeletons(rows: FilesTreeRow[], parentPath: string, level: number): void {
  for (let i = 0; i < SKELETON_WIDTHS.length; i += 1) {
    const width = SKELETON_WIDTHS[i] ?? 80;
    rows.push({
      kind: "skeleton",
      key: `skeleton:${parentPath}:${i}`,
      level,
      width,
      parentPath,
    });
  }
}

function sameList<T>(
  left: readonly T[] | undefined,
  right: readonly T[] | undefined,
  equal: (left: T, right: T) => boolean = Object.is,
): boolean {
  return (
    left === right ||
    Boolean(
      left &&
      right &&
      left.length === right.length &&
      left.every((item, index) => {
        const next = right[index];
        return next !== undefined && equal(item, next);
      }),
    )
  );
}

function sameEntry(left: FilesDirEntry, right: FilesDirEntry): boolean {
  return (
    left === right ||
    (left.name === right.name &&
      left.path === right.path &&
      left.kind === right.kind &&
      left.size === right.size &&
      left.ignored === right.ignored &&
      sameList(left.chain, right.chain))
  );
}

function sameTreeRow(left: FilesTreeRow, right: FilesTreeRow): boolean {
  if (
    left.key !== right.key ||
    left.level !== right.level ||
    left.parentPath !== right.parentPath
  ) {
    return false;
  }
  if (left.kind === "entry" && right.kind === "entry") {
    return (
      sameEntry(left.entry, right.entry) &&
      left.selected === right.selected &&
      left.expanded === right.expanded &&
      left.focused === right.focused &&
      left.loading === right.loading &&
      left.changeStatus === right.changeStatus &&
      left.containsChanges === right.containsChanges &&
      left.agentWrite === right.agentWrite &&
      sameList(left.matchSpans, right.matchSpans, (a, b) => a[0] === b[0] && a[1] === b[1])
    );
  }
  if (left.kind === "skeleton" && right.kind === "skeleton") return left.width === right.width;
  if (left.kind === "error" && right.kind === "error") return left.message === right.message;
  return (
    left.kind === "truncated" &&
    right.kind === "truncated" &&
    left.count === right.count &&
    left.total === right.total &&
    left.reason === right.reason
  );
}

export interface FilesTreeStoreState extends FilesTreeSnapshot {
  readonly rowKeys: readonly string[];
  readonly directoryVersion: number;
}

export interface FilesTreeModel {
  readonly store: Pick<StoreApi<FilesTreeStoreState>, "getState" | "getInitialState" | "subscribe">;
  readonly rows: KeyedStore<string, FilesTreeRow>;
  setFocusedRoot(
    rootKey: string,
    root: FilesRootInfo,
    meta?: FilesRootDisplayMeta,
    options?: SetFocusedRootOptions,
  ): void;
  setRootPending(rootKey: string, meta?: FilesRootDisplayMeta): void;
  setRootError(message: string | null): void;
  setOffline(offline: boolean): void;
  exportRootSnapshot(rootKey: string, options: ExportRootSnapshotOptions): FilesRootSnapshot | null;
  hydrateRootSnapshot(snapshot: FilesRootSnapshot, options?: HydrateRootSnapshotOptions): void;
  clearEnvironment(environmentId: string): void;
  togglePin(): boolean;
  setPinned(pinned: boolean): void;
  markDirLoading(rootKey: string, dirPath: string): void;
  setDirLoaded(
    rootKey: string,
    dirPath: string,
    entries: readonly FilesDirEntry[],
    truncated: boolean,
  ): void;
  setDirError(rootKey: string, dirPath: string, message: string): void;
  evictDir(rootKey: string, dirPath: string): void;
  getDirState(rootKey: string, dirPath: string): DirectoryLoadState | undefined;
  getLoadedDirs(rootKey: string): readonly string[];
  getAffectedLoadedDirs(
    rootKey: string,
    changedDirs: readonly string[],
    overflow?: boolean,
  ): readonly string[];
  updateRootBranch(rootKey: string, branch: string | null): void;
  setRootChanges(rootKey: string, snapshot: FilesChangesSnapshot): void;
  setRootAgentWrites(rootKey: string, writes: readonly FilesAgentWrite[]): void;
  setRootAgentWritesByHandle(rootHandle: string, writes: readonly FilesAgentWrite[]): void;
  getAgentWriteForHandle(rootHandle: string, path: string): FilesAgentWrite | undefined;
  setChangedOnly(changedOnly: boolean): void;
  toggleChangedOnly(): boolean;
  openFilter(): void;
  closeFilter(): void;
  toggleFilter(): boolean;
  setFilterQuery(query: string): void;
  setFilterLoading(rootKey: string, query: string): void;
  appendFilterChunk(
    rootKey: string,
    query: string,
    chunk: FilesFilterResultInput & {
      readonly reset?: boolean | undefined;
      readonly done?: boolean | undefined;
    },
  ): void;
  setFilterResult(rootKey: string, query: string, result: FilesFilterResultInput): void;
  setFilterError(rootKey: string, query: string, message: string): void;
  setExpanded(dirPath: string, expanded: boolean): boolean;
  toggleExpanded(dirPath: string): boolean;
  select(path: string | null): void;
  focus(path: string | null): void;
  setScrollOffset(offset: number): void;
  moveFocus(direction: "next" | "prev" | "first" | "last"): string | null;
  handleRightArrow(): FilesArrowOutcome;
  handleLeftArrow(): FilesArrowOutcome;
  typeAhead(query: string): string | null;
  getSnapshot(): FilesTreeSnapshot;
  subscribe(listener: () => void): () => void;
}

export function createFilesTreeModel(): FilesTreeModel {
  const roots = new Map<string, MutableRootState>();
  const rowStore = createKeyedStore<string, FilesTreeRow>({ equals: Object.is });

  let activeRootKey: string | null = null;
  let followedRootKey: string | null = null;
  let pinned = false;
  let offline = false;
  let changedOnly = false;
  let filterOpen = false;
  let filterQuery = "";
  let scrollRestoreVersion = 0;
  let pendingRootKey: string | null = null;
  let pendingMeta: FilesRootDisplayMeta | undefined;
  let rootError: string | null = null;
  let directoryVersion = 0;
  const store = createStore<FilesTreeStoreState>(() => ({
    ...buildSnapshot(),
    rowKeys: [],
    directoryVersion,
  }));

  function emit(): void {
    const previous = store.getState();
    const snapshot = buildSnapshot();
    const rows = snapshot.rows.map((row) => {
      const old = rowStore.get(row.key);
      return old && sameTreeRow(old, row) ? old : row;
    });
    const unchangedRows = sameList(previous.rows, rows);
    const rowKeys = rows.map((row) => row.key);
    const sameKeys = sameList(previous.rowKeys, rowKeys);
    rowStore.batch(() => {
      if (!sameKeys) {
        const visibleKeys = new Set(rowKeys);
        for (const key of previous.rowKeys) {
          if (!visibleKeys.has(key)) rowStore.delete(key);
        }
      }
      if (!unchangedRows) {
        for (const row of rows) rowStore.set(row.key, row);
      }
      store.setState(
        {
          ...snapshot,
          directoryVersion,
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

  function activeState(): MutableRootState | undefined {
    return activeRootKey ? roots.get(activeRootKey) : undefined;
  }

  function isFilterNarrowing(): boolean {
    return filterOpen && filterQuery.trim().length > 0;
  }

  function captureSavedBeforeFilter(state: MutableRootState): void {
    if (!state.savedBeforeFilter) {
      state.savedBeforeFilter = {
        expanded: new Set(state.expanded),
        scrollOffset: state.scrollOffset,
        focusedPath: state.focusedPath,
      };
    }
  }

  function restoreSavedAfterFilter(state: MutableRootState): void {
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

  function flattenDir(
    state: MutableRootState,
    dirPath: string,
    level: number,
    rows: FilesTreeRow[],
  ): void {
    const dirState = state.directories.get(dirPath);
    if (!dirState || dirState.status === "loading") {
      if (offline) {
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
      const agentWrite = !isDir && !offline ? state.agentWrites.get(entry.path) : undefined;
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
        flattenDir(state, entry.path, level + 1, rows);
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

  function flattenChangedNodes(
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
          flattenChangedNodes(state, node.children, node.path, level + 1, rows);
        }
      } else {
        const entry: FilesDirEntry = {
          name: node.name,
          path: node.path,
          kind: "file",
        };
        const agentWrite = !offline ? state.agentWrites.get(node.path) : undefined;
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

  function flattenFilteredNodes(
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
          flattenFilteredNodes(state, node.children, node.path, level + 1, rows);
        }
      } else {
        const entry: FilesDirEntry = {
          name: node.name,
          path: node.path,
          kind: node.entryKind,
        };
        const changeStatus = state.changesIndex.byPath.get(node.path)?.status;
        const agentWrite = !offline ? state.agentWrites.get(node.path) : undefined;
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

  function buildSnapshot(): FilesTreeSnapshot {
    const state = activeState();
    if (!state) {
      const rows: FilesTreeRow[] = [];
      if (pendingRootKey && !rootError && !offline) {
        appendSkeletons(rows, "", 1);
      }
      return {
        activeRootKey,
        activeRoot: null,
        computerName: pendingMeta?.computerName,
        isRemoteComputer: Boolean(pendingMeta?.isRemoteComputer),
        pinned,
        offline,
        rootLoading: !offline && pendingRootKey !== null && rootError === null,
        rootError,
        selectedPath: null,
        focusedPath: null,
        scrollOffset: 0,
        scrollRestoreVersion,
        expandedPaths: new Set(),
        changedOnly,
        changes: null,
        agentWrites: EMPTY_AGENT_WRITES,
        filterOpen,
        filterQuery,
        filterLoading: false,
        filterError: null,
        filterTotalMatches: 0,
        filterTruncated: false,
        filterMatchCount: 0,
        rows,
      };
    }

    const rows: FilesTreeRow[] = [];
    const narrowing = isFilterNarrowing();
    let filterMatchCount = 0;
    let filterTotalMatches = 0;
    let filterTruncated = false;

    if (narrowing) {
      const effectiveEntries = changedOnly
        ? state.filterEntries.filter((item) => state.changesIndex.byPath.has(item.path))
        : state.filterEntries;
      filterMatchCount = effectiveEntries.length;
      filterTotalMatches = changedOnly ? effectiveEntries.length : state.filterTotalMatches;
      filterTruncated = changedOnly ? false : state.filterTruncated;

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
        flattenFilteredNodes(state, tree, "", 1, rows);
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
    } else if (changedOnly) {
      if (state.changes) {
        const tree = buildChangedOnlyTree(state.changes.entries);
        flattenChangedNodes(state, tree, "", 1, rows);
      } else if (state.info.kind === "git" && !offline) {
        appendSkeletons(rows, "", 1);
      }
    } else {
      flattenDir(state, "", 1, rows);
    }
    const rootDirState = state.directories.get("");

    return {
      activeRootKey,
      activeRoot: state.info,
      computerName: state.computerName,
      isRemoteComputer: state.isRemoteComputer,
      pinned,
      offline,
      rootLoading:
        offline || narrowing
          ? false
          : changedOnly
            ? state.changes === null && state.info.kind === "git"
            : rootDirState?.status === "loading",
      rootError,
      selectedPath: state.selectedPath,
      focusedPath: state.focusedPath,
      scrollOffset: narrowing ? state.filterScrollOffset : state.scrollOffset,
      scrollRestoreVersion,
      expandedPaths: new Set(state.expanded),
      changedOnly,
      changes: state.changes,
      agentWrites: offline ? EMPTY_AGENT_WRITES : new Map(state.agentWrites),
      filterOpen,
      filterQuery,
      filterLoading: narrowing ? state.filterLoading : false,
      filterError: narrowing ? state.filterError : null,
      filterTotalMatches,
      filterTruncated,
      filterMatchCount,
      rows,
    };
  }

  function getSnapshot(): FilesTreeSnapshot {
    return store.getState();
  }

  function entryRows(): readonly Extract<FilesTreeRow, { kind: "entry" }>[] {
    return getSnapshot().rows.filter(
      (row): row is Extract<FilesTreeRow, { kind: "entry" }> => row.kind === "entry",
    );
  }

  return {
    store,
    rows: rowStore,
    setFocusedRoot(rootKey, root, meta, options): void {
      followedRootKey = rootKey;
      pendingRootKey = null;
      pendingMeta = undefined;
      rootError = null;
      const existing = roots.get(rootKey);
      const preserveKey = options?.preserveFromRootKey ?? null;
      const preserved =
        !existing && preserveKey && preserveKey !== rootKey ? roots.get(preserveKey) : undefined;
      if (existing) {
        existing.info = root;
        if (meta) {
          existing.computerName = meta.computerName;
          existing.isRemoteComputer = Boolean(meta.isRemoteComputer);
        }
      } else if (preserved) {
        roots.set(rootKey, {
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
          roots.delete(preserveKey);
          if (activeRootKey === preserveKey) {
            activeRootKey = rootKey;
          }
        }
      } else {
        roots.set(rootKey, {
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
      if (!pinned || activeRootKey === null) {
        const changedRoot = activeRootKey !== rootKey;
        activeRootKey = rootKey;
        if (changedRoot) {
          scrollRestoreVersion += 1;
          const nextState = roots.get(rootKey);
          if (filterOpen && nextState) {
            captureSavedBeforeFilter(nextState);
          }
        }
      }
      emit();
    },

    setRootPending(rootKey, meta): void {
      if (pinned && activeRootKey !== null) return;
      pendingRootKey = rootKey;
      pendingMeta = meta;
      rootError = null;
      if (!roots.has(rootKey)) {
        activeRootKey = null;
      } else {
        activeRootKey = rootKey;
      }
      emit();
    },

    setRootError(message): void {
      rootError = message;
      if (message !== null) pendingRootKey = null;
      emit();
    },

    setOffline(nextOffline): void {
      if (offline === nextOffline) return;
      offline = nextOffline;
      emit();
    },

    exportRootSnapshot(rootKey, options): FilesRootSnapshot | null {
      const state = roots.get(rootKey);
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
    },

    hydrateRootSnapshot(snapshot, options): void {
      directoryVersion += 1;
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
      roots.set(snapshot.rootKey, {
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
      pendingRootKey = null;
      pendingMeta = undefined;
      rootError = null;
      const activate = options?.activate ?? true;
      if (activate && (!pinned || activeRootKey === null)) {
        activeRootKey = snapshot.rootKey;
      }
      emit();
    },

    clearEnvironment(environmentId): void {
      const prefix = `${environmentId}:`;
      let changed = false;
      for (const key of Array.from(roots.keys())) {
        if (key.startsWith(prefix)) {
          roots.delete(key);
          changed = true;
        }
      }
      if (activeRootKey?.startsWith(prefix)) {
        activeRootKey = null;
        changed = true;
      }
      if (followedRootKey?.startsWith(prefix)) {
        followedRootKey = null;
      }
      if (changed) {
        pendingRootKey = null;
        rootError = null;
        emit();
      }
    },

    togglePin(): boolean {
      const next = !pinned;
      pinned = next;
      if (!pinned && followedRootKey && roots.has(followedRootKey)) {
        activeRootKey = followedRootKey;
      }
      emit();
      return pinned;
    },

    setPinned(nextPinned): void {
      if (pinned === nextPinned) return;
      pinned = nextPinned;
      if (!pinned && followedRootKey && roots.has(followedRootKey)) {
        activeRootKey = followedRootKey;
      }
      emit();
    },

    markDirLoading(rootKey, dirPath): void {
      const state = roots.get(rootKey);
      if (!state) return;
      const existing = state.directories.get(dirPath);
      if (existing?.status === "loading") return;
      state.directories.set(dirPath, { status: "loading" });
      emit();
    },

    setDirLoaded(rootKey, dirPath, entries, truncated): void {
      const state = roots.get(rootKey);
      if (!state) return;
      directoryVersion += 1;
      state.directories.set(dirPath, { status: "loaded", entries, truncated });
      if (dirPath === "" && state.focusedPath === null && entries.length > 0) {
        const first = entries[0];
        if (first) state.focusedPath = first.path;
      }
      emit();
    },

    setDirError(rootKey, dirPath, message): void {
      const state = roots.get(rootKey);
      if (!state) return;
      state.directories.set(dirPath, { status: "error", message });
      emit();
    },

    evictDir(rootKey, dirPath): void {
      const state = roots.get(rootKey);
      if (!state || !state.directories.has(dirPath)) return;
      directoryVersion += 1;
      state.directories.delete(dirPath);
      state.expanded.delete(dirPath);
      emit();
    },

    getDirState(rootKey, dirPath): DirectoryLoadState | undefined {
      return roots.get(rootKey)?.directories.get(dirPath);
    },

    getLoadedDirs(rootKey): readonly string[] {
      const state = roots.get(rootKey);
      if (!state) return [];
      const loaded: string[] = [];
      for (const [dirPath, dirState] of state.directories) {
        if (dirState.status === "loaded") {
          loaded.push(dirPath);
        }
      }
      return loaded.sort();
    },

    getAffectedLoadedDirs(rootKey, changedDirs, overflow): readonly string[] {
      const state = roots.get(rootKey);
      if (!state) return [];
      if (overflow) {
        const allLoaded: string[] = [];
        for (const [dirPath, dirState] of state.directories) {
          if (dirState.status === "loaded") allLoaded.push(dirPath);
        }
        return allLoaded.sort();
      }
      if (changedDirs.length === 0) return [];
      const changedSet = new Set(changedDirs);
      const affected: string[] = [];

      for (const [dirPath, dirState] of state.directories) {
        if (dirState.status !== "loaded") continue;
        if (changedSet.has(dirPath)) {
          affected.push(dirPath);
          continue;
        }
        // Check if any compacted single-child directory chain under `dirPath` was split or mutated.
        let hitsCompactedChain = false;
        for (const entry of dirState.entries) {
          if (entry.kind !== "dir" || !entry.chain || entry.chain.length < 2) continue;
          let prefix = dirPath;
          for (let i = 0; i < entry.chain.length - 1; i += 1) {
            const segment = entry.chain[i];
            if (!segment) continue;
            prefix = prefix === "" ? segment : `${prefix}/${segment}`;
            if (changedSet.has(prefix)) {
              hitsCompactedChain = true;
              break;
            }
          }
          if (hitsCompactedChain) break;
        }
        if (hitsCompactedChain) {
          affected.push(dirPath);
        }
      }

      return affected.sort();
    },

    updateRootBranch(rootKey, branch): void {
      const state = roots.get(rootKey);
      if (!state || state.info.branch === branch) return;
      state.info = { ...state.info, branch };
      emit();
    },

    setRootChanges(rootKey, snapshot): void {
      const state = roots.get(rootKey);
      if (!state) return;
      state.changes = snapshot;
      state.changesIndex = buildChangesIndex(snapshot.entries);
      emit();
    },

    setRootAgentWrites(rootKey, writes): void {
      const state = roots.get(rootKey);
      if (!state) return;
      if (sameAgentWrites(state.agentWrites, writes)) return;
      state.agentWrites = indexAgentWrites(state.agentWrites, writes);
      emit();
    },

    setRootAgentWritesByHandle(rootHandle, writes): void {
      let changed = false;
      for (const state of roots.values()) {
        if (state.info.handle !== rootHandle) continue;
        if (sameAgentWrites(state.agentWrites, writes)) continue;
        state.agentWrites = indexAgentWrites(state.agentWrites, writes);
        changed = true;
      }
      if (changed) emit();
    },

    getAgentWriteForHandle(rootHandle, path): FilesAgentWrite | undefined {
      if (offline) return undefined;
      for (const state of roots.values()) {
        if (state.info.handle === rootHandle) {
          return state.agentWrites.get(path);
        }
      }
      return undefined;
    },

    setChangedOnly(nextChangedOnly): void {
      if (changedOnly === nextChangedOnly) return;
      changedOnly = nextChangedOnly;
      emit();
    },

    toggleChangedOnly(): boolean {
      changedOnly = !changedOnly;
      emit();
      return changedOnly;
    },

    openFilter(): void {
      if (filterOpen) return;
      filterOpen = true;
      const state = activeState();
      if (state) {
        captureSavedBeforeFilter(state);
      }
      emit();
    },

    closeFilter(): void {
      if (!filterOpen && filterQuery.length === 0) return;
      filterOpen = false;
      filterQuery = "";
      for (const state of roots.values()) {
        restoreSavedAfterFilter(state);
      }
      scrollRestoreVersion += 1;
      emit();
    },

    toggleFilter(): boolean {
      if (filterOpen) {
        filterOpen = false;
        filterQuery = "";
        for (const state of roots.values()) {
          restoreSavedAfterFilter(state);
        }
        scrollRestoreVersion += 1;
      } else {
        filterOpen = true;
        const state = activeState();
        if (state) {
          captureSavedBeforeFilter(state);
        }
      }
      emit();
      return filterOpen;
    },

    setFilterQuery(query): void {
      if (filterQuery === query) return;
      filterQuery = query;
      const state = activeState();
      if (state) {
        state.filterCollapsed.clear();
        state.filterScrollOffset = 0;
        if (query.trim().length === 0) {
          state.filterEntries = [];
          state.filterResultQuery = null;
          state.filterLoading = false;
          state.filterError = null;
          state.filterTotalMatches = 0;
          state.filterTruncated = false;
        }
      }
      emit();
    },

    setFilterLoading(rootKey, query): void {
      const trimmed = query.trim();
      if (!filterOpen || filterQuery.trim() !== trimmed) return;
      const state = roots.get(rootKey);
      if (!state) return;
      state.filterLoading = true;
      state.filterError = null;
      if (state.filterResultQuery !== trimmed) {
        state.filterEntries = [];
        state.filterTotalMatches = 0;
        state.filterTruncated = false;
        state.filterResultQuery = trimmed;
      }
      emit();
    },

    appendFilterChunk(rootKey, query, chunk): void {
      const trimmed = query.trim();
      if (!filterOpen || filterQuery.trim() !== trimmed) return;
      const state = roots.get(rootKey);
      if (!state) return;
      if (chunk.reset || state.filterResultQuery !== trimmed) {
        state.filterEntries = [...chunk.entries];
        state.filterResultQuery = trimmed;
      } else {
        state.filterEntries = [...state.filterEntries, ...chunk.entries];
      }
      state.filterTotalMatches = chunk.totalMatches;
      state.filterTruncated = chunk.truncated;
      state.filterError = null;
      if (chunk.done) {
        state.filterLoading = false;
        const firstFile = state.filterEntries[0];
        if (
          firstFile &&
          (!state.focusedPath ||
            !state.filterEntries.some((item) => item.path === state.focusedPath))
        ) {
          state.focusedPath = firstFile.path;
        }
      }
      emit();
    },

    setFilterResult(rootKey, query, result): void {
      const trimmed = query.trim();
      if (!filterOpen || filterQuery.trim() !== trimmed) return;
      const state = roots.get(rootKey);
      if (!state) return;
      state.filterEntries = [...result.entries];
      state.filterResultQuery = trimmed;
      state.filterTotalMatches = result.totalMatches;
      state.filterTruncated = result.truncated;
      state.filterLoading = false;
      state.filterError = null;
      const firstFile = state.filterEntries[0];
      if (
        firstFile &&
        (!state.focusedPath || !state.filterEntries.some((item) => item.path === state.focusedPath))
      ) {
        state.focusedPath = firstFile.path;
      }
      emit();
    },

    setFilterError(rootKey, query, message): void {
      const trimmed = query.trim();
      if (!filterOpen || filterQuery.trim() !== trimmed) return;
      const state = roots.get(rootKey);
      if (!state) return;
      state.filterLoading = false;
      state.filterError = message;
      emit();
    },

    setExpanded(dirPath, expanded): boolean {
      const state = activeState();
      if (!state) return false;
      if (isFilterNarrowing()) {
        const currentlyExpanded = !state.filterCollapsed.has(dirPath);
        if (currentlyExpanded === expanded) return false;
        if (expanded) state.filterCollapsed.delete(dirPath);
        else state.filterCollapsed.add(dirPath);
        emit();
        return true;
      }
      if (changedOnly) {
        const currentlyExpanded = !state.changedCollapsed.has(dirPath);
        if (currentlyExpanded === expanded) return false;
        if (expanded) state.changedCollapsed.delete(dirPath);
        else state.changedCollapsed.add(dirPath);
        emit();
        return true;
      }
      const has = state.expanded.has(dirPath);
      if (has === expanded) return false;
      if (expanded) state.expanded.add(dirPath);
      else state.expanded.delete(dirPath);
      emit();
      return true;
    },

    toggleExpanded(dirPath): boolean {
      const state = activeState();
      if (!state) return false;
      if (isFilterNarrowing()) {
        const next = state.filterCollapsed.has(dirPath);
        if (next) state.filterCollapsed.delete(dirPath);
        else state.filterCollapsed.add(dirPath);
        emit();
        return next;
      }
      if (changedOnly) {
        const next = state.changedCollapsed.has(dirPath);
        if (next) state.changedCollapsed.delete(dirPath);
        else state.changedCollapsed.add(dirPath);
        emit();
        return next;
      }
      const next = !state.expanded.has(dirPath);
      if (next) state.expanded.add(dirPath);
      else state.expanded.delete(dirPath);
      emit();
      return next;
    },

    select(path): void {
      const state = activeState();
      if (!state) return;
      if (state.selectedPath === path && state.focusedPath === path) return;
      state.selectedPath = path;
      if (path !== null) state.focusedPath = path;
      emit();
    },

    focus(path): void {
      const state = activeState();
      if (!state || state.focusedPath === path) return;
      state.focusedPath = path;
      emit();
    },

    setScrollOffset(offset): void {
      const state = activeState();
      if (!state) return;
      const clamped = Math.max(0, offset);
      if (isFilterNarrowing()) {
        if (state.filterScrollOffset === clamped) return;
        state.filterScrollOffset = clamped;
        store.setState({ scrollOffset: clamped });
        return;
      }
      if (state.scrollOffset === clamped) return;
      state.scrollOffset = clamped;
      store.setState({ scrollOffset: clamped });
    },

    moveFocus(direction): string | null {
      const state = activeState();
      const rows = entryRows();
      if (!state || rows.length === 0) return null;
      const currentIndex = state.focusedPath
        ? rows.findIndex((r) => r.entry.path === state.focusedPath)
        : -1;
      let targetIndex: number;
      if (direction === "first") targetIndex = 0;
      else if (direction === "last") targetIndex = rows.length - 1;
      else if (direction === "next")
        targetIndex = currentIndex < 0 ? 0 : Math.min(rows.length - 1, currentIndex + 1);
      else targetIndex = currentIndex < 0 ? 0 : Math.max(0, currentIndex - 1);

      const target = rows[targetIndex];
      if (!target) return null;
      state.focusedPath = target.entry.path;
      emit();
      return target.entry.path;
    },

    handleRightArrow(): FilesArrowOutcome {
      const state = activeState();
      const rows = entryRows();
      if (!state || rows.length === 0) return { action: "none", path: null };
      const idx = rows.findIndex((r) => r.entry.path === state.focusedPath);
      const current = idx >= 0 ? rows[idx] : rows[0];
      if (!current || current.entry.kind !== "dir") return { action: "none", path: null };

      if (!current.expanded) {
        if (isFilterNarrowing()) state.filterCollapsed.delete(current.entry.path);
        else if (changedOnly) state.changedCollapsed.delete(current.entry.path);
        else state.expanded.add(current.entry.path);
        state.focusedPath = current.entry.path;
        emit();
        return { action: "expand", path: current.entry.path };
      }

      const nextRow = rows[idx + 1];
      if (nextRow && nextRow.level > current.level) {
        state.focusedPath = nextRow.entry.path;
        emit();
        return { action: "focus-child", path: nextRow.entry.path };
      }
      return { action: "none", path: null };
    },

    handleLeftArrow(): FilesArrowOutcome {
      const state = activeState();
      const rows = entryRows();
      if (!state || rows.length === 0) return { action: "none", path: null };
      const idx = rows.findIndex((r) => r.entry.path === state.focusedPath);
      const current = idx >= 0 ? rows[idx] : undefined;
      if (!current) return { action: "none", path: null };

      if (current.entry.kind === "dir" && current.expanded) {
        if (isFilterNarrowing()) state.filterCollapsed.add(current.entry.path);
        else if (changedOnly) state.changedCollapsed.add(current.entry.path);
        else state.expanded.delete(current.entry.path);
        emit();
        return { action: "collapse", path: current.entry.path };
      }

      if (current.parentPath !== "") {
        state.focusedPath = current.parentPath;
        emit();
        return { action: "focus-parent", path: current.parentPath };
      }
      return { action: "none", path: null };
    },

    typeAhead(query): string | null {
      const trimmed = query.trim().toLowerCase();
      if (!trimmed) return null;
      const state = activeState();
      const rows = entryRows();
      if (!state || rows.length === 0) return null;
      const currentIndex = state.focusedPath
        ? rows.findIndex((r) => r.entry.path === state.focusedPath)
        : -1;
      const start = currentIndex >= 0 ? (currentIndex + 1) % rows.length : 0;
      for (let offset = 0; offset < rows.length; offset += 1) {
        const candidate = rows[(start + offset) % rows.length];
        if (!candidate) continue;
        if (candidate.entry.name.toLowerCase().startsWith(trimmed)) {
          state.focusedPath = candidate.entry.path;
          emit();
          return candidate.entry.path;
        }
      }
      return null;
    },

    getSnapshot,

    subscribe: store.subscribe,
  };
}

import type { KeyedStore, StoreApi } from "@sigo/state";

import type {
  FilesAgentWrite,
  FilesChangesSnapshot,
  FilesChangeStatus,
  FilesDirEntry,
  FilesRootInfo,
  FilesSearchEntry,
  FilesSearchMatchSpan,
} from "../contract.ts";
import type { FilesChangesIndex } from "./files-changes-projection.ts";
import type { FilesRootSnapshot } from "./files-snapshot-cache.ts";

// Files tree model types, comparison helpers, and shared constants (ADR-0039, SIGO-420).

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

export interface MutableRootState {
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
export const SKELETON_WIDTHS: readonly number[] = [96, 132, 74];
export const EMPTY_AGENT_WRITES: ReadonlyMap<string, FilesAgentWrite> = new Map();

export function sameAgentWrite(left: FilesAgentWrite | undefined, right: FilesAgentWrite): boolean {
  return (
    left?.path === right.path &&
    left.agentName === right.agentName &&
    left.updatedAt === right.updatedAt &&
    left.expiresAt === right.expiresAt
  );
}

export function indexAgentWrites(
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

export function sameAgentWrites(
  prev: ReadonlyMap<string, FilesAgentWrite>,
  next: readonly FilesAgentWrite[],
): boolean {
  if (prev.size !== next.length) return false;
  return next.every((item) => sameAgentWrite(prev.get(item.path), item));
}

export function appendSkeletons(rows: FilesTreeRow[], parentPath: string, level: number): void {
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

export function sameList<T>(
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

export function sameEntry(left: FilesDirEntry, right: FilesDirEntry): boolean {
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

export function sameTreeRow(left: FilesTreeRow, right: FilesTreeRow): boolean {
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

export type FilesTreeSnapshotSource = Omit<
  FilesTreeModelContext,
  "store" | "emit" | "activeState" | "isFilterNarrowing" | "getSnapshot" | "entryRows"
>;

export interface FilesTreeModelContext {
  readonly roots: Map<string, MutableRootState>;
  readonly rowStore: KeyedStore<string, FilesTreeRow>;
  store: StoreApi<FilesTreeStoreState>;
  activeRootKey: string | null;
  followedRootKey: string | null;
  pinned: boolean;
  offline: boolean;
  changedOnly: boolean;
  filterOpen: boolean;
  filterQuery: string;
  scrollRestoreVersion: number;
  pendingRootKey: string | null;
  pendingMeta: FilesRootDisplayMeta | undefined;
  rootError: string | null;
  directoryVersion: number;
  emit(): void;
  activeState(): MutableRootState | undefined;
  isFilterNarrowing(): boolean;
  getSnapshot(): FilesTreeSnapshot;
  entryRows(): readonly Extract<FilesTreeRow, { kind: "entry" }>[];
}

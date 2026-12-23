import type { Accessor } from "nsh";

/**
 * Files right sidebar (`DeskFiles`) and `FilePeek` projection slice and action types
 * (ADR-0087, `SIGO-1112`).
 */
export interface FilesRailEntrySliceVm {
  readonly path: string;
  readonly name: string;
  readonly isDirectory: boolean;
  readonly expanded: boolean;
  readonly loading: boolean;
  readonly depth: number;
  readonly gitStatus: string | null;
  readonly containsChanges: boolean;
  readonly ignored: boolean;
  readonly liveAgent: string | null;
  readonly matchStart: number | null;
  readonly matchEnd: number | null;
}

export interface FilesChangeEntrySliceVm {
  readonly path: string;
  readonly name: string;
  readonly dir: string;
  readonly status: string;
  readonly untracked: boolean;
  readonly added: number;
  readonly removed: number;
  readonly binary: boolean;
  readonly liveAgent: string | null;
}

export interface FilesRailSliceVm {
  readonly open: boolean;
  readonly activeTab: string;
  readonly environmentId: string;
  readonly spaceId: string;
  readonly rootHandle: string;
  readonly rootName: string;
  readonly rootDetail: string;
  readonly rootPath: string;
  readonly isGitRepo: boolean;
  readonly isLocal: boolean;
  readonly pinned: boolean;
  readonly offline: boolean;
  readonly offlineDetail: string;
  readonly loading: boolean;
  readonly filterOpen: boolean;
  readonly filterQuery: string;
  readonly selectedPath: string | null;
  readonly entries: readonly FilesRailEntrySliceVm[];
  readonly changes: readonly FilesChangeEntrySliceVm[];
  readonly changesFileCount: number;
  readonly changesAdded: number;
  readonly changesRemoved: number;
  readonly error: string | null;
}

export interface FilePeekSliceVm {
  readonly open: boolean;
  readonly source: string;
  readonly environmentId: string;
  readonly rootHandle: string;
  readonly path: string;
  readonly resolvedPath: string;
  readonly name: string;
  readonly dir: string;
  readonly viewMode: string;
  readonly hasDiff: boolean;
  readonly isMarkdown: boolean;
  readonly kind: string;
  readonly mime: string;
  readonly content: string;
  readonly diffPatch: string;
  readonly added: number;
  readonly removed: number;
  readonly lineCount: number;
  readonly totalLineCount: number;
  readonly truncated: boolean;
  readonly sizeBytes: number;
  readonly isLocal: boolean;
  readonly canOpenExternally: boolean;
  readonly canPinAsPane: boolean;
  readonly liveAgent: string | null;
  readonly originLabel: string | null;
  readonly highlightLine: number | null;
  readonly highlightColumn: number | null;
  readonly error: string | null;
}

/** Codes of `LocalFileError` in `sigo-native/src/local_files.rs`. */
export type LocalFileFailure =
  | "invalid_path"
  | "not_found"
  | "not_file"
  | "not_directory"
  | "package"
  | "not_local"
  | "failed";

export interface SigoFilesModule {
  setRailOpen(open: boolean, spaceId: string): void;
  setRailTab(tab: string): void;
  togglePin(): void;
  selectPath(path: string | null): void;
  setFilter(open: boolean, query: string): void;
  toggleDir(path: string): void;
  openFilePeek(path: string, mode: string | null): void;
  /** `environmentId` and `coreId` are those of the pane that shows the card. */
  openFileFromChat(
    environmentId: string,
    coreId: string,
    path: string,
    diffPatch: string | null,
  ): void;
  retryFilePeek(): void;
  setPeekViewMode(mode: string): void;
  closeFilePeek(): void;
  /** Resolves to why the file did not open, or `null` once macOS took it. */
  openFilePeekExternally(): Promise<LocalFileFailure | null>;
  revealInFinder(path: string): Promise<LocalFileFailure | null>;
  openInFinder(path: string): Promise<LocalFileFailure | null>;
  /** `environmentId` and `coreId` are those of the scene that holds the pane. */
  readFileForPane(
    environmentId: string,
    coreId: string,
    path: string,
  ): Promise<Accessor<FilePeekSliceVm>>;
}

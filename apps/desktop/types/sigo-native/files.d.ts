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
  /** The rows of this folder are known, so it opens also while its computer is away. */
  readonly listed: boolean;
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
  /** A Remote machine shares the Environment of its computer and differs by its core. */
  readonly coreId: string;
  readonly spaceId: string;
  readonly rootHandle: string;
  readonly rootName: string;
  readonly rootDetail: string;
  readonly rootPath: string;
  readonly isGitRepo: boolean;
  readonly isLocal: boolean;
  readonly pinned: boolean;
  readonly offline: boolean;
  /** Names the computer that is away; empty unless `offline`. */
  readonly offlineTitle: string;
  /** Says how old the shown files are; empty unless `offline`. */
  readonly offlineDetail: string;
  readonly loading: boolean;
  readonly filterOpen: boolean;
  readonly filterQuery: string;
  /** Every file that matches the filter, `null` without an answer to a query. */
  readonly filterTotalMatches: number | null;
  /** `entries` holds only the first 2,000 of those matches. */
  /** Whether more files match than `filterLimit`, the most that are listed. */
  readonly filterTruncated: boolean;
  readonly filterLimit: number;
  readonly selectedPath: string | null;
  readonly entries: readonly FilesRailEntrySliceVm[];
  readonly changes: readonly FilesChangeEntrySliceVm[];
  /** `loading` | `notGit` | `unavailable` | `ready`: what an empty `changes` means. */
  readonly changesState: string;
  readonly changesFileCount: number;
  readonly changesAdded: number;
  readonly changesRemoved: number;
  readonly error: string | null;
}

/** Lines `start` to `end`, from 1 and both included. */
export interface FileLineRangeVm {
  readonly start: number;
  readonly end: number;
}

export interface FilePeekSliceVm {
  readonly open: boolean;
  readonly source: string;
  readonly environmentId: string;
  /** A Remote machine shares the Environment of its computer and differs by its core. */
  readonly coreId: string;
  readonly rootHandle: string;
  readonly path: string;
  readonly resolvedPath: string;
  readonly name: string;
  readonly dir: string;
  readonly viewMode: string;
  readonly hasDiff: boolean;
  readonly isMarkdown: boolean;
  readonly kind: string;
  /** Is the content current, or the last version read. */
  readonly freshness: "live" | "deleted" | "offline";
  readonly mime: string;
  readonly content: string;
  /** Names the bytes of an image for `SigoFiles.fileImage`. Other bytes, other id. */
  readonly imageId: number | null;
  /** The lines the agent in `liveAgent` wrote since it began. */
  readonly writtenLines: readonly FileLineRangeVm[];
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

export interface SigoFilesModule {
  /** Opens or closes the rail and keeps the choice in `SidebarChromeSnapshot`. */
  setRailOpen(open: boolean, spaceId: string): void;
  setRailTab(tab: string): void;
  togglePin(): void;
  selectPath(path: string | null): void;
  setFilter(open: boolean, query: string): void;
  toggleDir(path: string): void;
  openFilePeek(path: string, mode: string | null): void;
  /**
   * The diff of a changed file of the rail as a unified patch, empty when it has no lines to show.
   * Resolves to `null` when its computer could not be asked.
   */
  readChange(path: string): Promise<string | null>;
  /** `environmentId` and `coreId` are those of the pane that shows the card. */
  openFileFromChat(
    environmentId: string,
    coreId: string,
    path: string,
    diffPatch: string | null,
  ): void;
  /**
   * Follows `href` as written in the file `path`: a web page or an email address opens in its app,
   * another file on the same computer in File Peek. Every other link does nothing.
   * Returns the path of a file that does not open because its computer is offline, else `null`.
   */
  openFileLink(environmentId: string, coreId: string, path: string, href: string): string | null;
  /** The bytes of an image that an open file shows, `null` once no open file does. */
  fileImage(imageId: number): Uint8Array | null;
  retryFilePeek(): void;
  setPeekViewMode(mode: string): void;
  closeFilePeek(): void;
  /**
   * The two below put one line into the focused terminal, without Enter, when it is on the given
   * computer. They return a `TerminalInsertError` code, or `null` once it was sent.
   */
  insertIntoFocusedTerminal(environmentId: string, coreId: string, text: string): string | null;
  /** Escapes the absolute `path` for the shell. */
  insertPathIntoFocusedTerminal(environmentId: string, coreId: string, path: string): string | null;
  /** The three below resolve to a `LocalFileError` code, or `null` once macOS took the path. */
  openExternally(path: string): Promise<string | null>;
  revealInFinder(path: string): Promise<string | null>;
  openInFinder(path: string): Promise<string | null>;
  /**
   * Opens the file of a pane and returns its id. `environmentId` and `coreId` are those of the
   * scene that holds the pane. The file stays live until `closeFilePane`.
   */
  openFilePane(environmentId: string, coreId: string, path: string): number;
  filePane(id: number): Promise<Accessor<FilePeekSliceVm>>;
  closeFilePane(id: number): void;
}

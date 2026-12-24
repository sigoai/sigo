import type { StoreApi } from "@sigo/state";
import type { TerminalReference } from "@sigo/terminals/contract";

import type {
  FilesChannelEndReason,
  FilesChangesSnapshot,
  FilesDiffHunk,
  FilesDirEntry,
  FilesErrorCode,
  FilesFileDiffMeta,
  FilesFileReadMeta,
  FilesFileReadPurpose,
  FilesOperationPriority,
  FilesRootInfo,
  FilesSearchEntry,
  FilesTerminalPathTarget,
  FilesTerminalResolveMode,
  FilesWatchEvent,
} from "../contract.ts";

// Public Files client types (ADR-0038, ADR-0039, SIGO-420).

export type FilesClientErrorCode = FilesErrorCode | "disconnected" | "protocol_error";

export class FilesClientError extends Error {
  readonly code: FilesClientErrorCode;

  constructor(code: FilesClientErrorCode, message: string) {
    super(message);
    this.name = "FilesClientError";
    this.code = code;
  }
}

export type FilesChannelStatus = "idle" | "connecting" | "open" | "reconnecting" | "closed";

export interface FilesChannelState {
  readonly status: FilesChannelStatus;
  readonly endReason: FilesChannelEndReason | undefined;
}

export interface FilesRequestOptions {
  readonly priority?: FilesOperationPriority | undefined;
  readonly signal?: AbortSignal | undefined;
}

export interface FilesDirListReply {
  readonly root: string;
  readonly path: string;
  readonly entries: readonly FilesDirEntry[];
  readonly truncated: boolean;
}

export interface FilesFileReadOptions extends FilesRequestOptions {
  readonly maxBytes?: number | undefined;
  readonly purpose?: FilesFileReadPurpose | undefined;
  /** Fired as soon as the first `file.read.meta` frame arrives, before content chunks complete. */
  readonly onMeta?: ((meta: FilesFileReadMeta) => void) | undefined;
  /** Fired for each raw binary chunk received during streaming. */
  readonly onChunk?: ((chunk: Uint8Array, seq: number) => void) | undefined;
}

export interface FilesFileReadReply {
  readonly meta: FilesFileReadMeta;
  readonly bytes: Uint8Array;
  readonly partial: boolean;
}

export interface FilesFileDiffOptions extends FilesRequestOptions {
  /** Fired as soon as the `file.diff.meta` frame arrives, before hunk chunks finish streaming. */
  readonly onMeta?: ((meta: FilesFileDiffMeta) => void) | undefined;
}

export interface FilesFileDiffReply {
  readonly meta: FilesFileDiffMeta;
  readonly hunks: readonly FilesDiffHunk[];
}

export interface FilesSearchChunk {
  readonly root: string;
  readonly seq: number;
  readonly entries: readonly FilesSearchEntry[];
  readonly ancestors: readonly string[];
  readonly done: boolean;
  readonly totalMatches: number;
  readonly truncated: boolean;
  readonly indexTruncated?: boolean | undefined;
}

export interface FilesSearchOptions extends FilesRequestOptions {
  readonly limit?: number | undefined;
  /** Fired for each streamed `search.chunk` frame as results arrive. */
  readonly onChunk?: ((chunk: FilesSearchChunk) => void) | undefined;
}

export interface FilesSearchReply {
  readonly root: string;
  readonly query: string;
  readonly entries: readonly FilesSearchEntry[];
  readonly ancestors: readonly string[];
  readonly totalMatches: number;
  readonly truncated: boolean;
  readonly indexTruncated?: boolean | undefined;
}

export interface FilesWatchOptions {
  readonly signal?: AbortSignal | undefined;
  /** The watch started again after a lost connection. What changed meanwhile sent no event. */
  readonly onReconnect?: (() => void) | undefined;
  /** The computer ended the watch for good, for example because it restarted and forgot the root. */
  readonly onEnd?: ((error: FilesClientError) => void) | undefined;
}

export interface FilesOpenFileRootTarget {
  readonly environmentId: string;
  readonly coreId: string;
  readonly path: string;
}

export interface FilesOpenSpaceRootTarget {
  readonly environmentId: string;
  readonly coreId: string;
  readonly spaceId: string;
}

export interface FilesOpenFileRootReply {
  readonly root: FilesRootInfo;
  readonly relativePath: string;
}

export interface FilesTerminalResolveOptions extends FilesRequestOptions {
  readonly mode?: FilesTerminalResolveMode | undefined;
}

export type FilesTerminalResolveReply =
  | { readonly found: false }
  | {
      readonly found: true;
      readonly root?: FilesRootInfo | undefined;
      readonly relativePath?: string | undefined;
      readonly matchedLiteral?: boolean | undefined;
    };

export interface FilesChannelStoreState extends FilesChannelState {
  readonly watchingRoots: ReadonlySet<string>;
}

export interface FilesChannelClient {
  readonly store?: Pick<
    StoreApi<FilesChannelStoreState>,
    "getState" | "getInitialState" | "subscribe"
  >;
  isWatchingRoot?(root: string): boolean;

  openRoot(reference: TerminalReference, options?: FilesRequestOptions): Promise<FilesRootInfo>;
  /** Resolve an absolute file path on a target core into an opaque Files root handle and canonical relative path (SIGO-432). */
  openRootForFile?(
    target: FilesOpenFileRootTarget,
    options?: FilesRequestOptions,
  ): Promise<FilesOpenFileRootReply>;
  /** Resolve a Space repository on a target core into an opaque Files root handle (SIGO-606). */
  openRootForSpace?(
    target: FilesOpenSpaceRootTarget,
    options?: FilesRequestOptions,
  ): Promise<FilesRootInfo>;
  /** Resolve a clicked or hovered terminal output path on the target Environment (ADR-0038, SIGO-429). */
  resolveTerminalPath?(
    reference: TerminalReference,
    target: FilesTerminalPathTarget,
    options?: FilesTerminalResolveOptions,
  ): Promise<FilesTerminalResolveReply>;
  listDir(root: string, path: string, options?: FilesRequestOptions): Promise<FilesDirListReply>;
  readFile(root: string, path: string, options?: FilesFileReadOptions): Promise<FilesFileReadReply>;
  readDiff(root: string, path: string, options?: FilesFileDiffOptions): Promise<FilesFileDiffReply>;
  search(root: string, query: string, options?: FilesSearchOptions): Promise<FilesSearchReply>;
  watchRoot(
    root: string,
    onEvent: (event: FilesWatchEvent) => void,
    options?: FilesWatchOptions,
  ): Promise<() => void>;
  watchChanges(
    root: string,
    onSnapshot: (snapshot: FilesChangesSnapshot) => void,
    options?: FilesWatchOptions,
  ): Promise<() => void>;
  /** Report device/tab visibility so remote machine polling pauses while hidden (ADR-0038, SIGO-427). */
  setVisible?(visible: boolean): void;
  /** Track an open file (Peek or File pane) on a root so remote polling re-reads it every 2 s. */
  trackOpenFile?(root: string, path: string): () => void;
  getState(): FilesChannelState;
  subscribe(listener: () => void): () => void;
  dispose(): void;
}

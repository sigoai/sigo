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
  FilesRequestHeader,
  FilesResponseHeader,
  FilesRootInfo,
  FilesSearchEntry,
  FilesTerminalPathTarget,
  FilesTerminalResolveMode,
  FilesWatchCursor,
  FilesWatchEvent,
} from "../contract.ts";

// Public Files channel client types (ADR-0038, ADR-0039, SIGO-420).

export type FilesClientErrorCode = FilesErrorCode | "disconnected" | "protocol_error";

export class FilesClientError extends Error {
  readonly code: FilesClientErrorCode;

  constructor(code: FilesClientErrorCode, message: string) {
    super(message);
    this.name = "FilesClientError";
    this.code = code;
  }
}

export interface FilesClientTransport {
  send(bytes: Uint8Array<ArrayBuffer>): void;
  close(): void;
}

export interface FilesClientTransportEvents {
  open(): void;
  message(bytes: Uint8Array): void;
  close(): void;
}

export type FilesTransportFactory = (
  events: FilesClientTransportEvents,
) => FilesClientTransport | Promise<FilesClientTransport>;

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

export interface FilesChannelClientOptions {
  readonly connect: FilesTransportFactory;
  readonly maxConcurrentOps?: number | undefined;
  readonly reconnectBaseDelayMs?: number | undefined;
  readonly reconnectMaxDelayMs?: number | undefined;
  readonly onEnd?: ((reason: FilesChannelEndReason) => void) | undefined;
}

export interface FilesWatchOptions {
  readonly signal?: AbortSignal | undefined;
  readonly onReconnect?: (() => void) | undefined;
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

const PRIORITY_RANK: Readonly<Record<FilesOperationPriority, number>> = {
  pane: 0,
  peek: 1,
  prefetch: 2,
};

export interface StreamAccumulator {
  meta: FilesFileReadMeta | undefined;
  partial: boolean;
  expectedSeq: number;
  totalBytes: number;
  readonly chunks: Uint8Array[];
  readonly onMeta?: ((meta: FilesFileReadMeta) => void) | undefined;
  readonly onChunk?: ((chunk: Uint8Array, seq: number) => void) | undefined;
  readonly resolve: (reply: FilesFileReadReply) => void;
}

export interface DiffStreamAccumulator {
  meta: FilesFileDiffMeta | undefined;
  expectedSeq: number;
  totalBytes: number;
  readonly chunks: Uint8Array[];
  readonly onMeta?: ((meta: FilesFileDiffMeta) => void) | undefined;
  readonly resolve: (reply: FilesFileDiffReply) => void;
}

export interface SearchStreamAccumulator {
  readonly root: string;
  readonly query: string;
  expectedSeq: number;
  readonly entries: FilesSearchEntry[];
  readonly ancestors: string[];
  readonly seenAncestors: Set<string>;
  readonly onChunk?: ((chunk: FilesSearchChunk) => void) | undefined;
  readonly resolve: (reply: FilesSearchReply) => void;
}

export type FilesOpRequestHeader = Exclude<
  FilesRequestHeader,
  { op: "cancel" | "watch" | "changes.watch" | "visibility" | "open_files" }
>;

export interface QueuedOp {
  readonly id: number;
  readonly priority: FilesOperationPriority;
  readonly header: FilesOpRequestHeader;
  readonly signal: AbortSignal | undefined;
  readonly cleanupAbort: () => void;
  readonly resolve?: ((response: FilesResponseHeader) => void) | undefined;
  readonly stream?: StreamAccumulator | undefined;
  readonly diffStream?: DiffStreamAccumulator | undefined;
  readonly searchStream?: SearchStreamAccumulator | undefined;
  readonly reject: (error: FilesClientError) => void;
}

export interface ActiveWatch {
  wireId: number;
  readonly op: "watch" | "changes.watch";
  readonly root: string;
  readonly onEvent?: ((event: FilesWatchEvent) => void) | undefined;
  readonly onSnapshot?: ((snapshot: FilesChangesSnapshot) => void) | undefined;
  acknowledged: boolean;
  cursor?: FilesWatchCursor;
  catchUpTo?: number;
  readonly onReconnect?: (() => void) | undefined;
  sentOnWire: boolean;
  settled: boolean;
  disposed: boolean;
  readonly cleanupAbort: () => void;
  resolveInitial: ((unsubscribe: () => void) => void) | undefined;
  rejectInitial: ((error: FilesClientError) => void) | undefined;
  readonly unsubscribe: () => void;
}

export interface FilesChannelClientContext {
  readonly options: FilesChannelClientOptions;
  readonly store: StoreApi<FilesChannelStoreState>;
  readonly configuredMax: number;
  readonly reconnectBaseMs: number;
  readonly reconnectMaxMs: number;
  readonly inFlight: Map<number, QueuedOp>;
  readonly queue: QueuedOp[];
  readonly activeWatches: Set<ActiveWatch>;
  readonly watchesByWireId: Map<number, ActiveWatch>;
  readonly openFileCounts: Map<string, Map<string, number>>;
  transport: FilesClientTransport | undefined;
  ready: boolean;
  resumableWatches: boolean;
  topicWatches: boolean;
  disposed: boolean;
  reconnectAttempt: number;
  reconnectTimer: ReturnType<typeof setTimeout> | undefined;
  nextId: number;
  connectionSeq: number;
  visible: boolean;
  negotiatedMax: number;
  ensureConnected: () => void;
}

export { PRIORITY_RANK };

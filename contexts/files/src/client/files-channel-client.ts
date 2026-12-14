import { createStore, type StoreApi } from "@sigo/state";
import type { TerminalReference } from "@sigo/terminals/contract";

import {
  decodeFilesFrame,
  encodeFilesFrame,
  FILES_DIFF_MAX_PAYLOAD_BYTES,
  FILES_IMAGE_MAX_BYTES,
  FILES_MAX_CONCURRENT_OPS,
  FILES_MAX_OPEN_WATCHED_FILES,
  filesDiffHunksSchema,
  FILES_RESUME_VERSION,
  FILES_TOPIC_VERSION,
  type FilesWatchCursor,
  FilesFrameError,
  validateRelativePath,
  type DecodedFilesFrame,
  type FilesChangesSnapshot,
  type FilesChannelEndReason,
  type FilesDiffHunk,
  type FilesDirEntry,
  type FilesErrorCode,
  type FilesFileDiffMeta,
  type FilesFileReadMeta,
  type FilesFileReadPurpose,
  type FilesOperationPriority,
  type FilesRequestHeader,
  type FilesResponseHeader,
  type FilesRootInfo,
  type FilesSearchEntry,
  type FilesTerminalPathTarget,
  type FilesTerminalResolveMode,
  type FilesWatchEvent,
} from "../contract.ts";

// React-free multiplexed Files channel client (ADR-0038, ADR-0039, SIGO-420):
// enforces max 8 concurrent in-flight operations, priority queueing (`pane > peek > prefetch`),
// per-request cancellation, and automatic reconnect across WebSocket, MessagePort, and Relay transports.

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

interface StreamAccumulator {
  meta: FilesFileReadMeta | undefined;
  partial: boolean;
  expectedSeq: number;
  totalBytes: number;
  readonly chunks: Uint8Array[];
  readonly onMeta?: ((meta: FilesFileReadMeta) => void) | undefined;
  readonly onChunk?: ((chunk: Uint8Array, seq: number) => void) | undefined;
  readonly resolve: (reply: FilesFileReadReply) => void;
}

interface DiffStreamAccumulator {
  meta: FilesFileDiffMeta | undefined;
  expectedSeq: number;
  totalBytes: number;
  readonly chunks: Uint8Array[];
  readonly onMeta?: ((meta: FilesFileDiffMeta) => void) | undefined;
  readonly resolve: (reply: FilesFileDiffReply) => void;
}

interface SearchStreamAccumulator {
  readonly root: string;
  readonly query: string;
  expectedSeq: number;
  readonly entries: FilesSearchEntry[];
  readonly ancestors: string[];
  readonly seenAncestors: Set<string>;
  readonly onChunk?: ((chunk: FilesSearchChunk) => void) | undefined;
  readonly resolve: (reply: FilesSearchReply) => void;
}

interface QueuedOp {
  readonly id: number;
  readonly priority: FilesOperationPriority;
  readonly header: Exclude<
    FilesRequestHeader,
    { op: "cancel" | "watch" | "changes.watch" | "visibility" | "open_files" }
  >;
  readonly signal: AbortSignal | undefined;
  readonly cleanupAbort: () => void;
  readonly resolve?: ((response: FilesResponseHeader) => void) | undefined;
  readonly stream?: StreamAccumulator | undefined;
  readonly diffStream?: DiffStreamAccumulator | undefined;
  readonly searchStream?: SearchStreamAccumulator | undefined;
  readonly reject: (error: FilesClientError) => void;
}

const utf8StrictDecoder = new TextDecoder("utf-8", { fatal: true });

function concatChunks(chunks: readonly Uint8Array[], totalBytes: number): Uint8Array {
  if (totalBytes === 0 || chunks.length === 0) return new Uint8Array(0);
  if (chunks.length === 1 && chunks[0]) return chunks[0];
  const merged = new Uint8Array(totalBytes);
  let offset = 0;
  for (const chunk of chunks) {
    merged.set(chunk, offset);
    offset += chunk.byteLength;
  }
  return merged;
}

interface ActiveWatch {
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

export function createFilesChannelClient(options: FilesChannelClientOptions): FilesChannelClient {
  const configuredMax = options.maxConcurrentOps ?? FILES_MAX_CONCURRENT_OPS;
  const reconnectBaseMs = options.reconnectBaseDelayMs ?? 300;
  const reconnectMaxMs = options.reconnectMaxDelayMs ?? 5_000;

  let negotiatedMax = configuredMax;
  const store = createStore<FilesChannelStoreState>(() => ({
    status: "idle",
    endReason: undefined,
    watchingRoots: new Set(),
  }));
  let transport: FilesClientTransport | undefined;
  let ready = false;
  let resumableWatches = false;
  let topicWatches = false;
  let disposed = false;
  let reconnectAttempt = 0;
  let reconnectTimer: ReturnType<typeof setTimeout> | undefined;
  let nextId = 1;
  let connectionSeq = 0;

  const inFlight = new Map<number, QueuedOp>();
  const queue: QueuedOp[] = [];
  const activeWatches = new Set<ActiveWatch>();
  const watchesByWireId = new Map<number, ActiveWatch>();
  let visible = true;
  const openFileCounts = new Map<string, Map<string, number>>();

  function sendVisibility(): void {
    if (!ready || !transport || disposed) return;
    try {
      transport.send(encodeFilesFrame({ id: 0, op: "visibility", visible }));
    } catch {
      // Transport closed before visibility update; state will replay after reconnect.
    }
  }

  function sendOpenFiles(root: string): void {
    if (!ready || !transport || disposed) return;
    const counts = openFileCounts.get(root);
    const paths = counts ? [...counts.keys()].slice(0, FILES_MAX_OPEN_WATCHED_FILES) : [];
    try {
      transport.send(encodeFilesFrame({ id: 0, op: "open_files", root, paths }));
    } catch {
      // Transport closed before open-files update; state will replay after reconnect.
    }
  }

  function syncSessionControlState(): void {
    if (!visible) {
      sendVisibility();
    }
    for (const [root, counts] of openFileCounts) {
      if (counts.size > 0) {
        sendOpenFiles(root);
      }
    }
  }

  function setState(next: FilesChannelState): void {
    const state = store.getState();
    if (state.status === next.status && state.endReason === next.endReason) return;
    store.setState({
      ...next,
      ...(next.status !== "open" && state.watchingRoots.size > 0 && { watchingRoots: new Set() }),
    });
  }

  function syncWatchingRoots(): void {
    const roots = new Set<string>();
    for (const watch of activeWatches) {
      if (watch.op === "watch" && watch.acknowledged) roots.add(watch.root);
    }
    const previous = store.getState().watchingRoots;
    if (roots.size !== previous.size || [...roots].some((root) => !previous.has(root))) {
      store.setState({ watchingRoots: roots });
    }
  }

  function insertQueued(op: QueuedOp): void {
    const rank = PRIORITY_RANK[op.priority];
    let index = queue.length;
    for (let i = 0; i < queue.length; i += 1) {
      const existing = queue[i];
      if (existing && PRIORITY_RANK[existing.priority] > rank) {
        index = i;
        break;
      }
    }
    queue.splice(index, 0, op);
  }

  function sendWatchSub(watch: ActiveWatch): void {
    if (!ready || !transport || disposed || watch.disposed || watch.sentOnWire) return;
    watch.sentOnWire = true;
    watchesByWireId.set(watch.wireId, watch);
    try {
      transport.send(
        encodeFilesFrame({
          id: watch.wireId,
          op: watch.op,
          root: watch.root,
          ...(resumableWatches && {
            resume: {
              ...(topicWatches && { topic: true as const }),
              ...(watch.cursor && {
                cursor: topicWatches
                  ? watch.cursor
                  : { id: watch.cursor.generation, seq: watch.cursor.seq },
              }),
            },
          }),
        }),
      );
    } catch {
      watch.sentOnWire = false;
      watchesByWireId.delete(watch.wireId);
    }
  }

  function flushWatches(): void {
    if (!ready || !transport || disposed) return;
    for (const watch of activeWatches) {
      if (!watch.disposed && !watch.sentOnWire) {
        sendWatchSub(watch);
      }
    }
  }

  function failWatches(code: FilesClientErrorCode, message: string): void {
    for (const watch of Array.from(activeWatches)) {
      watch.disposed = true;
      watch.cleanupAbort();
      watchesByWireId.delete(watch.wireId);
      activeWatches.delete(watch);
      if (!watch.settled && watch.rejectInitial) {
        watch.settled = true;
        const reject = watch.rejectInitial;
        watch.resolveInitial = undefined;
        watch.rejectInitial = undefined;
        reject(new FilesClientError(code, message));
      }
    }
  }

  function pump(): void {
    if (!ready || !transport || disposed) return;
    const limit = Math.min(configuredMax, negotiatedMax);
    while (inFlight.size < limit && queue.length > 0) {
      const next = queue.shift();
      if (!next) break;
      if (next.signal?.aborted) {
        next.cleanupAbort();
        next.reject(new FilesClientError("cancelled", "Operation cancelled."));
        continue;
      }
      inFlight.set(next.id, next);
      try {
        transport.send(encodeFilesFrame(next.header));
      } catch {
        inFlight.delete(next.id);
        next.cleanupAbort();
        next.reject(new FilesClientError("disconnected", "Failed to send Files channel frame."));
      }
    }
  }

  function failInFlight(code: FilesClientErrorCode, message: string): void {
    for (const op of inFlight.values()) {
      op.cleanupAbort();
      op.reject(new FilesClientError(code, message));
    }
    inFlight.clear();
  }

  function failQueue(code: FilesClientErrorCode, message: string): void {
    while (queue.length > 0) {
      const op = queue.shift();
      if (!op) break;
      op.cleanupAbort();
      op.reject(new FilesClientError(code, message));
    }
  }

  function clearReconnectTimer(): void {
    if (reconnectTimer !== undefined) {
      clearTimeout(reconnectTimer);
      reconnectTimer = undefined;
    }
  }

  function handleTransportClose(seq: number): void {
    if (seq !== connectionSeq) return;
    transport = undefined;
    ready = false;
    failInFlight("disconnected", "Files channel disconnected.");

    if (disposed) {
      setState({ status: "closed", endReason: store.getState().endReason });
      return;
    }

    const endReason = store.getState().endReason;
    if (endReason === "access_revoked" || endReason === "protocol_error") {
      failQueue("disconnected", `Files channel ended (${endReason}).`);
      failWatches("disconnected", `Files channel ended (${endReason}).`);
      setState({ status: "closed", endReason });
      return;
    }

    // Prepare active watches for re-subscription with fresh wire ids on next `hello`.
    watchesByWireId.clear();
    for (const watch of activeWatches) {
      watch.sentOnWire = false;
      watch.acknowledged = false;
      watch.wireId = nextId++;
    }

    if (queue.length > 0 || activeWatches.size > 0) {
      setState({ status: "reconnecting", endReason });
      scheduleReconnect();
    } else {
      setState({ status: "idle", endReason });
    }
  }

  function scheduleReconnect(): void {
    if (disposed || reconnectTimer !== undefined) return;
    const delay = Math.min(reconnectBaseMs * 2 ** reconnectAttempt, reconnectMaxMs);
    reconnectAttempt += 1;
    reconnectTimer = setTimeout(() => {
      reconnectTimer = undefined;
      if (!disposed && !transport && (queue.length > 0 || activeWatches.size > 0)) {
        ensureConnected();
      }
    }, delay);
  }

  function handleMessage(seq: number, bytes: Uint8Array): void {
    if (seq !== connectionSeq || disposed) return;
    let decoded: DecodedFilesFrame<FilesResponseHeader>;
    try {
      decoded = decodeFilesFrame(bytes, "down");
    } catch (error) {
      if (error instanceof FilesFrameError) {
        setState({ status: "closed", endReason: "protocol_error" });
        transport?.close();
        return;
      }
      throw error;
    }
    const { header, payload } = decoded;

    if (header.op === "hello") {
      ready = true;
      resumableWatches = header.version >= FILES_RESUME_VERSION;
      topicWatches = header.version >= FILES_TOPIC_VERSION;
      negotiatedMax = Math.max(1, Math.min(configuredMax, header.maxConcurrentOps));
      reconnectAttempt = 0;
      setState({ status: "open", endReason: undefined });
      syncSessionControlState();
      flushWatches();
      pump();
      return;
    }

    if (header.op === "end") {
      setState({ status: store.getState().status, endReason: header.reason });
      options.onEnd?.(header.reason);
      return;
    }

    if (header.op === "watch.ok" || header.op === "changes.watch.ok") {
      const watch = watchesByWireId.get(header.id);
      if (!watch || watch.disposed || watch.acknowledged) return;
      const generation = header.resume?.generation ?? header.resume?.id;
      const through = header.resume?.resumed ? header.resume.through : undefined;
      if (!generation) delete watch.cursor;
      else if (!header.resume?.resumed) watch.cursor = { generation, seq: 0 };
      if (watch.cursor && through !== undefined && through > watch.cursor.seq)
        watch.catchUpTo = through;
      else delete watch.catchUpTo;
      watch.acknowledged = watch.catchUpTo === undefined;
      syncWatchingRoots();
      if (watch.settled) {
        if (!header.resume?.resumed) watch.onReconnect?.();
      } else if (watch.resolveInitial) {
        watch.settled = true;
        const resolve = watch.resolveInitial;
        watch.resolveInitial = undefined;
        watch.rejectInitial = undefined;
        resolve(watch.unsubscribe);
      }
      return;
    }

    if (header.op === "watch.event") {
      const watch = watchesByWireId.get(header.id);
      if (watch && !watch.disposed && watch.onEvent) {
        if (watch.cursor && header.seq <= watch.cursor.seq) return;
        watch.onEvent({
          root: header.root,
          seq: header.seq,
          dirs: header.dirs,
          files: header.files,
          gitMetaChanged: header.gitMetaChanged,
          changesChanged: header.changesChanged,
          ...(header.branch !== undefined ? { branch: header.branch } : {}),
          ...(header.overflow ? { overflow: true } : {}),
          ...(header.agentWrites !== undefined ? { agentWrites: header.agentWrites } : {}),
        });
        if (watch.cursor) watch.cursor = { ...watch.cursor, seq: header.seq };
        if (watch.catchUpTo !== undefined && header.seq >= watch.catchUpTo) {
          delete watch.catchUpTo;
          watch.acknowledged = true;
          syncWatchingRoots();
        }
      }
      return;
    }

    if (header.op === "changes.event") {
      const watch = watchesByWireId.get(header.id);
      if (watch && !watch.disposed && watch.onSnapshot) {
        if (watch.cursor && header.seq <= watch.cursor.seq) return;
        watch.onSnapshot(header.snapshot);
        if (watch.cursor) watch.cursor = { ...watch.cursor, seq: header.seq };
        if (watch.catchUpTo !== undefined && header.seq >= watch.catchUpTo) {
          delete watch.catchUpTo;
          watch.acknowledged = true;
          syncWatchingRoots();
        }
      }
      return;
    }

    if (header.op === "error") {
      const watchForError = watchesByWireId.get(header.id);
      if (watchForError) {
        watchesByWireId.delete(header.id);
        activeWatches.delete(watchForError);
        watchForError.disposed = true;
        watchForError.cleanupAbort();
        syncWatchingRoots();
        if (!watchForError.settled && watchForError.rejectInitial) {
          watchForError.settled = true;
          const reject = watchForError.rejectInitial;
          watchForError.resolveInitial = undefined;
          watchForError.rejectInitial = undefined;
          reject(new FilesClientError(header.code, header.message));
        }
        return;
      }
    }

    const op = inFlight.get(header.id);
    if (!op) return;

    if (header.op === "error") {
      inFlight.delete(header.id);
      op.cleanupAbort();
      op.reject(new FilesClientError(header.code, header.message));
      pump();
      return;
    }

    if (op.stream) {
      if (header.op === "file.read.meta") {
        if (op.stream.meta) {
          inFlight.delete(header.id);
          op.cleanupAbort();
          op.reject(
            new FilesClientError("protocol_error", "Duplicate file.read.meta frame received."),
          );
          pump();
          return;
        }
        op.stream.meta = header.meta;
        op.stream.partial = header.partial;
        op.stream.onMeta?.(header.meta);
        if (header.done) {
          inFlight.delete(header.id);
          op.cleanupAbort();
          op.stream.resolve({
            meta: header.meta,
            bytes: new Uint8Array(0),
            partial: header.partial,
          });
          pump();
        }
        return;
      }

      if (header.op === "file.read.chunk") {
        if (!op.stream.meta || header.seq !== op.stream.expectedSeq) {
          inFlight.delete(header.id);
          op.cleanupAbort();
          op.reject(new FilesClientError("protocol_error", "Out-of-order file.read.chunk frame."));
          pump();
          return;
        }
        op.stream.expectedSeq += 1;
        if (op.stream.totalBytes + payload.byteLength > FILES_IMAGE_MAX_BYTES) {
          inFlight.delete(header.id);
          op.cleanupAbort();
          op.reject(
            new FilesClientError("protocol_error", "Streamed file payload exceeded maximum limit."),
          );
          pump();
          return;
        }
        if (payload.byteLength > 0) {
          const copy = new Uint8Array(payload.byteLength);
          copy.set(payload);
          op.stream.chunks.push(copy);
          op.stream.totalBytes += copy.byteLength;
          op.stream.onChunk?.(copy, header.seq);
        }
        if (header.done) {
          inFlight.delete(header.id);
          op.cleanupAbort();
          op.stream.resolve({
            meta: op.stream.meta,
            bytes: concatChunks(op.stream.chunks, op.stream.totalBytes),
            partial: op.stream.partial,
          });
          pump();
        }
        return;
      }

      inFlight.delete(header.id);
      op.cleanupAbort();
      op.reject(new FilesClientError("protocol_error", "Unexpected response for file.read."));
      pump();
      return;
    }

    if (op.diffStream) {
      if (header.op === "file.diff.meta") {
        if (op.diffStream.meta) {
          inFlight.delete(header.id);
          op.cleanupAbort();
          op.reject(
            new FilesClientError("protocol_error", "Duplicate file.diff.meta frame received."),
          );
          pump();
          return;
        }
        op.diffStream.meta = header.meta;
        op.diffStream.onMeta?.(header.meta);
        if (header.done) {
          inFlight.delete(header.id);
          op.cleanupAbort();
          op.diffStream.resolve({ meta: header.meta, hunks: [] });
          pump();
        }
        return;
      }

      if (header.op === "file.diff.chunk") {
        if (!op.diffStream.meta || header.seq !== op.diffStream.expectedSeq) {
          inFlight.delete(header.id);
          op.cleanupAbort();
          op.reject(new FilesClientError("protocol_error", "Out-of-order file.diff.chunk frame."));
          pump();
          return;
        }
        op.diffStream.expectedSeq += 1;
        if (op.diffStream.totalBytes + payload.byteLength > FILES_DIFF_MAX_PAYLOAD_BYTES) {
          inFlight.delete(header.id);
          op.cleanupAbort();
          op.reject(
            new FilesClientError("protocol_error", "Streamed diff payload exceeded maximum limit."),
          );
          pump();
          return;
        }
        if (payload.byteLength > 0) {
          const copy = new Uint8Array(payload.byteLength);
          copy.set(payload);
          op.diffStream.chunks.push(copy);
          op.diffStream.totalBytes += copy.byteLength;
        }
        if (header.done) {
          inFlight.delete(header.id);
          op.cleanupAbort();
          try {
            const merged = concatChunks(op.diffStream.chunks, op.diffStream.totalBytes);
            const parsedJson: unknown = JSON.parse(utf8StrictDecoder.decode(merged));
            const validated = filesDiffHunksSchema.safeParse(parsedJson);
            if (!validated.success) {
              op.reject(
                new FilesClientError("protocol_error", "Diff hunks failed schema validation."),
              );
              pump();
              return;
            }
            op.diffStream.resolve({ meta: op.diffStream.meta, hunks: validated.data });
          } catch {
            op.reject(new FilesClientError("protocol_error", "Diff payload is not valid JSON."));
          }
          pump();
        }
        return;
      }

      inFlight.delete(header.id);
      op.cleanupAbort();
      op.reject(new FilesClientError("protocol_error", "Unexpected response for file.diff."));
      pump();
      return;
    }

    if (op.searchStream) {
      if (header.op !== "search.chunk") {
        inFlight.delete(header.id);
        op.cleanupAbort();
        op.reject(new FilesClientError("protocol_error", "Unexpected response for search."));
        pump();
        return;
      }
      if (header.seq !== op.searchStream.expectedSeq) {
        inFlight.delete(header.id);
        op.cleanupAbort();
        op.reject(new FilesClientError("protocol_error", "Out-of-order search.chunk frame."));
        pump();
        return;
      }
      op.searchStream.expectedSeq += 1;
      for (const entry of header.entries) {
        op.searchStream.entries.push(entry);
      }
      for (const ancestor of header.ancestors) {
        if (!op.searchStream.seenAncestors.has(ancestor)) {
          op.searchStream.seenAncestors.add(ancestor);
          op.searchStream.ancestors.push(ancestor);
        }
      }
      const chunk: FilesSearchChunk = {
        root: header.root,
        seq: header.seq,
        entries: header.entries,
        ancestors: header.ancestors,
        done: header.done,
        totalMatches: header.totalMatches,
        truncated: header.truncated,
        ...(header.indexTruncated ? { indexTruncated: true } : {}),
      };
      op.searchStream.onChunk?.(chunk);
      if (header.done) {
        inFlight.delete(header.id);
        op.cleanupAbort();
        op.searchStream.resolve({
          root: header.root,
          query: op.searchStream.query,
          entries: op.searchStream.entries,
          ancestors: op.searchStream.ancestors,
          totalMatches: header.totalMatches,
          truncated: header.truncated,
          ...(header.indexTruncated ? { indexTruncated: true } : {}),
        });
        pump();
      }
      return;
    }

    inFlight.delete(header.id);
    op.cleanupAbort();
    op.resolve?.(header);
    pump();
  }

  function ensureConnected(): void {
    if (disposed || transport || store.getState().status === "connecting") return;
    clearReconnectTimer();
    const seq = ++connectionSeq;
    ready = false;
    setState({ status: "connecting", endReason: undefined });

    const events: FilesClientTransportEvents = {
      open: () => {
        // Wait for server `hello` frame before sending requests.
      },
      message: (bytes) => handleMessage(seq, bytes),
      close: () => handleTransportClose(seq),
    };

    const attach = (opened: FilesClientTransport): void => {
      if (disposed || seq !== connectionSeq) {
        opened.close();
        return;
      }
      transport = opened;
      if (ready) {
        flushWatches();
        pump();
      }
    };

    try {
      const openedOrPromise = options.connect(events);
      if (openedOrPromise instanceof Promise) {
        void openedOrPromise.then(attach, () => handleTransportClose(seq));
      } else {
        attach(openedOrPromise);
      }
    } catch {
      handleTransportClose(seq);
    }
  }

  function enqueueOp<TResult>(
    buildHeader: (
      id: number,
    ) => Exclude<
      FilesRequestHeader,
      { op: "cancel" | "watch" | "changes.watch" | "visibility" | "open_files" }
    >,
    requestOptions: FilesRequestOptions | undefined,
    buildHandlers: (
      resolve: (value: TResult) => void,
    ) => Pick<QueuedOp, "resolve" | "stream" | "diffStream" | "searchStream">,
  ): Promise<TResult> {
    if (disposed || store.getState().status === "closed") {
      return Promise.reject(
        new FilesClientError("disconnected", "Files channel client is closed."),
      );
    }
    const signal = requestOptions?.signal;
    if (signal?.aborted) {
      return Promise.reject(new FilesClientError("cancelled", "Operation cancelled."));
    }
    const id = nextId++;
    const priority = requestOptions?.priority ?? "pane";
    const header = buildHeader(id);

    return new Promise<TResult>((resolve, reject) => {
      const onAbort = () => {
        const queuedIndex = queue.findIndex((item) => item.id === id);
        if (queuedIndex >= 0) {
          const [removed] = queue.splice(queuedIndex, 1);
          removed?.cleanupAbort();
          reject(new FilesClientError("cancelled", "Operation cancelled."));
          return;
        }
        const active = inFlight.get(id);
        if (active) {
          inFlight.delete(id);
          active.cleanupAbort();
          if (ready && transport) {
            try {
              transport.send(encodeFilesFrame({ id: 0, op: "cancel", targetId: id }));
            } catch {
              // Transport already closed; ignore cancel send failure.
            }
          }
          reject(new FilesClientError("cancelled", "Operation cancelled."));
          pump();
        }
      };

      signal?.addEventListener("abort", onAbort, { once: true });
      const cleanupAbort = () => {
        signal?.removeEventListener("abort", onAbort);
      };

      insertQueued({
        id,
        priority,
        header,
        signal,
        cleanupAbort,
        ...buildHandlers(resolve),
        reject,
      });

      if (ready && transport) {
        pump();
      } else {
        ensureConnected();
      }
    });
  }

  function enqueue(
    buildHeader: (
      id: number,
    ) => Exclude<
      FilesRequestHeader,
      { op: "cancel" | "watch" | "changes.watch" | "visibility" | "open_files" }
    >,
    requestOptions?: FilesRequestOptions,
  ): Promise<FilesResponseHeader> {
    return enqueueOp<FilesResponseHeader>(buildHeader, requestOptions, (resolve) => ({ resolve }));
  }

  function startSubscription(
    op: "watch" | "changes.watch",
    root: string,
    handlers: {
      readonly onEvent?: ((event: FilesWatchEvent) => void) | undefined;
      readonly onSnapshot?: ((snapshot: FilesChangesSnapshot) => void) | undefined;
    },
    watchOptions?: FilesWatchOptions,
  ): Promise<() => void> {
    if (disposed || store.getState().status === "closed") {
      return Promise.reject(
        new FilesClientError("disconnected", "Files channel client is closed."),
      );
    }
    const signal = watchOptions?.signal;
    if (signal?.aborted) {
      return Promise.reject(new FilesClientError("cancelled", "Operation cancelled."));
    }

    return new Promise<() => void>((resolve, reject) => {
      const wireId = nextId++;

      const unsubscribe = (): void => {
        if (watch.disposed) return;
        watch.disposed = true;
        watch.cleanupAbort();
        activeWatches.delete(watch);
        watchesByWireId.delete(watch.wireId);
        syncWatchingRoots();
        if (watch.sentOnWire && ready && transport) {
          try {
            transport.send(encodeFilesFrame({ id: 0, op: "cancel", targetId: watch.wireId }));
          } catch {
            // Transport already closed; ignore cancel send failure.
          }
        }
        if (!watch.settled && watch.rejectInitial) {
          watch.settled = true;
          const rej = watch.rejectInitial;
          watch.resolveInitial = undefined;
          watch.rejectInitial = undefined;
          rej(new FilesClientError("cancelled", "Operation cancelled."));
        }
      };

      const onAbort = (): void => {
        unsubscribe();
      };
      signal?.addEventListener("abort", onAbort, { once: true });

      const watch: ActiveWatch = {
        wireId,
        op,
        root,
        ...(handlers.onEvent ? { onEvent: handlers.onEvent } : {}),
        ...(handlers.onSnapshot ? { onSnapshot: handlers.onSnapshot } : {}),
        acknowledged: false,
        onReconnect: watchOptions?.onReconnect,
        sentOnWire: false,
        settled: false,
        disposed: false,
        cleanupAbort: () => {
          signal?.removeEventListener("abort", onAbort);
        },
        resolveInitial: resolve,
        rejectInitial: reject,
        unsubscribe,
      };

      activeWatches.add(watch);
      if (ready && transport) {
        sendWatchSub(watch);
      } else {
        ensureConnected();
      }
    });
  }

  return {
    async openRoot(reference, requestOptions): Promise<FilesRootInfo> {
      const reply = await enqueue((id) => ({ id, op: "root.open", reference }), requestOptions);
      if (reply.op !== "root.open.ok") {
        throw new FilesClientError("protocol_error", "Unexpected response for root.open.");
      }
      return reply.root;
    },

    async openRootForFile(target, requestOptions): Promise<FilesOpenFileRootReply> {
      const reply = await enqueue(
        (id) => ({
          id,
          op: "root.open_file",
          environmentId: target.environmentId,
          coreId: target.coreId,
          path: target.path,
        }),
        requestOptions,
      );
      if (reply.op !== "root.open.ok" || !reply.relativePath) {
        throw new FilesClientError("protocol_error", "Unexpected response for root.open_file.");
      }
      return { root: reply.root, relativePath: reply.relativePath };
    },

    async openRootForSpace(target, requestOptions): Promise<FilesRootInfo> {
      const reply = await enqueue(
        (id) => ({
          id,
          op: "root.open_space",
          environmentId: target.environmentId,
          coreId: target.coreId,
          spaceId: target.spaceId,
        }),
        requestOptions,
      );
      if (reply.op !== "root.open.ok") {
        throw new FilesClientError("protocol_error", "Unexpected response for root.open_space.");
      }
      return reply.root;
    },

    async resolveTerminalPath(
      reference,
      target,
      requestOptions,
    ): Promise<FilesTerminalResolveReply> {
      const mode = requestOptions?.mode;
      const reply = await enqueue(
        (id) => ({
          id,
          op: "terminal.resolve",
          reference,
          target,
          ...(mode !== undefined ? { mode } : {}),
        }),
        {
          priority: requestOptions?.priority ?? (mode === "check" ? "prefetch" : "peek"),
          signal: requestOptions?.signal,
        },
      );
      if (reply.op !== "terminal.resolve.ok") {
        throw new FilesClientError("protocol_error", "Unexpected response for terminal.resolve.");
      }
      if (!reply.found) return { found: false };
      return {
        found: true,
        ...(reply.root !== undefined ? { root: reply.root } : {}),
        ...(reply.relativePath !== undefined ? { relativePath: reply.relativePath } : {}),
        ...(reply.matchedLiteral ? { matchedLiteral: true } : {}),
      };
    },

    async listDir(root, path, requestOptions): Promise<FilesDirListReply> {
      const reply = await enqueue((id) => ({ id, op: "dir.list", root, path }), requestOptions);
      if (reply.op !== "dir.list.ok") {
        throw new FilesClientError("protocol_error", "Unexpected response for dir.list.");
      }
      return {
        root: reply.root,
        path: reply.path,
        entries: reply.entries,
        truncated: reply.truncated,
      };
    },

    readFile(root, path, requestOptions): Promise<FilesFileReadReply> {
      return enqueueOp<FilesFileReadReply>(
        (id) => ({
          id,
          op: "file.read",
          root,
          path,
          ...(requestOptions?.maxBytes !== undefined && { maxBytes: requestOptions.maxBytes }),
          ...(requestOptions?.purpose !== undefined && { purpose: requestOptions.purpose }),
        }),
        {
          priority: requestOptions?.priority ?? "peek",
          signal: requestOptions?.signal,
        },
        (resolve) => ({
          stream: {
            meta: undefined,
            partial: false,
            expectedSeq: 0,
            totalBytes: 0,
            chunks: [],
            onMeta: requestOptions?.onMeta,
            onChunk: requestOptions?.onChunk,
            resolve,
          },
        }),
      );
    },

    readDiff(root, path, requestOptions): Promise<FilesFileDiffReply> {
      return enqueueOp<FilesFileDiffReply>(
        (id) => ({
          id,
          op: "file.diff",
          root,
          path,
        }),
        {
          priority: requestOptions?.priority ?? "peek",
          signal: requestOptions?.signal,
        },
        (resolve) => ({
          diffStream: {
            meta: undefined,
            expectedSeq: 0,
            totalBytes: 0,
            chunks: [],
            onMeta: requestOptions?.onMeta,
            resolve,
          },
        }),
      );
    },

    search(root, query, requestOptions): Promise<FilesSearchReply> {
      return enqueueOp<FilesSearchReply>(
        (id) => ({
          id,
          op: "search",
          root,
          query,
          ...(requestOptions?.limit !== undefined && { limit: requestOptions.limit }),
        }),
        {
          priority: requestOptions?.priority ?? "pane",
          signal: requestOptions?.signal,
        },
        (resolve) => ({
          searchStream: {
            root,
            query,
            expectedSeq: 0,
            entries: [],
            ancestors: [],
            seenAncestors: new Set(),
            onChunk: requestOptions?.onChunk,
            resolve,
          },
        }),
      );
    },

    watchRoot(root, onEvent, watchOptions): Promise<() => void> {
      return startSubscription("watch", root, { onEvent }, watchOptions);
    },

    watchChanges(root, onSnapshot, watchOptions): Promise<() => void> {
      return startSubscription("changes.watch", root, { onSnapshot }, watchOptions);
    },

    setVisible(nextVisible): void {
      if (visible === nextVisible) return;
      visible = nextVisible;
      sendVisibility();
    },

    trackOpenFile(root, path): () => void {
      const checked = validateRelativePath(path);
      if (!checked.ok || checked.path === "" || root.length === 0) {
        return () => {};
      }
      const normalized = checked.path;
      let counts = openFileCounts.get(root);
      if (!counts) {
        counts = new Map();
        openFileCounts.set(root, counts);
      }
      const prev = counts.get(normalized) ?? 0;
      counts.set(normalized, prev + 1);
      if (prev === 0) {
        sendOpenFiles(root);
      }
      let active = true;
      return () => {
        if (!active) return;
        active = false;
        const currentCounts = openFileCounts.get(root);
        if (!currentCounts) return;
        const current = currentCounts.get(normalized) ?? 0;
        if (current <= 1) {
          currentCounts.delete(normalized);
          if (currentCounts.size === 0) {
            openFileCounts.delete(root);
          }
          sendOpenFiles(root);
        } else {
          currentCounts.set(normalized, current - 1);
        }
      };
    },

    store,
    isWatchingRoot: (root) => store.getState().watchingRoots.has(root),
    getState: store.getState,
    subscribe: store.subscribe,

    dispose(): void {
      if (disposed) return;
      disposed = true;
      clearReconnectTimer();
      connectionSeq += 1;
      ready = false;
      const activeTransport = transport;
      transport = undefined;
      activeTransport?.close();
      failInFlight("disconnected", "Files channel client disposed.");
      failQueue("disconnected", "Files channel client disposed.");
      failWatches("disconnected", "Files channel client disposed.");
      setState({ status: "closed", endReason: store.getState().endReason });
      store.dispose();
    },
  };
}

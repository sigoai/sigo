import { createStore } from "@sigo/state";

import { FILES_MAX_CONCURRENT_OPS, validateRelativePath, type FilesRootInfo } from "../contract.ts";
import {
  failWatches,
  flushWatches,
  sendOpenFiles,
  sendVisibility,
  setState,
} from "./files-channel-client-control.ts";
import { handleMessage } from "./files-channel-client-messages.ts";
import { enqueue, enqueueOp, startSubscription } from "./files-channel-client-requests.ts";
import {
  clearReconnectTimer,
  failInFlight,
  failQueue,
  handleTransportClose,
  pump as pumpTransport,
} from "./files-channel-client-transport.ts";
import {
  FilesClientError,
  type FilesChannelClient,
  type FilesChannelClientContext,
  type FilesChannelClientOptions,
  type FilesChannelStoreState,
  type FilesClientTransport,
  type FilesClientTransportEvents,
  type FilesDirListReply,
  type FilesFileDiffReply,
  type FilesFileReadReply,
  type FilesOpenFileRootReply,
  type FilesSearchReply,
  type FilesTerminalResolveReply,
} from "./files-channel-client-types.ts";

export * from "./files-channel-client-types.ts";

// React-free multiplexed Files channel client (ADR-0038, ADR-0039, SIGO-420):
// enforces max 8 concurrent in-flight operations, priority queueing (`pane > peek > prefetch`),
// per-request cancellation, and automatic reconnect across WebSocket, MessagePort, and Relay transports.

export function createFilesChannelClient(options: FilesChannelClientOptions): FilesChannelClient {
  const configuredMax = options.maxConcurrentOps ?? FILES_MAX_CONCURRENT_OPS;
  const reconnectBaseMs = options.reconnectBaseDelayMs ?? 300;
  const reconnectMaxMs = options.reconnectMaxDelayMs ?? 5_000;

  const store = createStore<FilesChannelStoreState>(() => ({
    status: "idle",
    endReason: undefined,
    watchingRoots: new Set(),
  }));

  const ctx: FilesChannelClientContext = {
    options,
    store,
    configuredMax,
    reconnectBaseMs,
    reconnectMaxMs,
    inFlight: new Map(),
    queue: [],
    activeWatches: new Set(),
    watchesByWireId: new Map(),
    openFileCounts: new Map(),
    transport: undefined,
    ready: false,
    resumableWatches: false,
    topicWatches: false,
    disposed: false,
    reconnectAttempt: 0,
    reconnectTimer: undefined,
    nextId: 1,
    connectionSeq: 0,
    visible: true,
    negotiatedMax: configuredMax,
    ensureConnected: () => {
      ensureConnected();
    },
  };

  function ensureConnected(): void {
    if (ctx.disposed || ctx.transport || ctx.store.getState().status === "connecting") return;
    clearReconnectTimer(ctx);
    const seq = ++ctx.connectionSeq;
    ctx.ready = false;
    setState(ctx, { status: "connecting", endReason: undefined });

    const events: FilesClientTransportEvents = {
      open: () => {
        // Wait for server `hello` frame before sending requests.
      },
      message: (bytes) => {
        handleMessage(ctx, seq, bytes);
      },
      close: () => {
        handleTransportClose(ctx, seq);
      },
    };

    const attach = (opened: FilesClientTransport): void => {
      if (ctx.disposed || seq !== ctx.connectionSeq) {
        opened.close();
        return;
      }
      ctx.transport = opened;
      if (ctx.ready) {
        flushWatches(ctx);
        pumpTransport(ctx);
      }
    };

    try {
      const openedOrPromise = options.connect(events);
      if (openedOrPromise instanceof Promise) {
        void openedOrPromise.then(attach, () => {
          handleTransportClose(ctx, seq);
        });
      } else {
        attach(openedOrPromise);
      }
    } catch {
      handleTransportClose(ctx, seq);
    }
  }

  return {
    async openRoot(reference, requestOptions): Promise<FilesRootInfo> {
      const reply = await enqueue(
        ctx,
        (id) => ({ id, op: "root.open", reference }),
        requestOptions,
      );
      if (reply.op !== "root.open.ok") {
        throw new FilesClientError("protocol_error", "Unexpected response for root.open.");
      }
      return reply.root;
    },

    async openRootForFile(target, requestOptions): Promise<FilesOpenFileRootReply> {
      const reply = await enqueue(
        ctx,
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
        ctx,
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
        ctx,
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
      const reply = await enqueue(
        ctx,
        (id) => ({ id, op: "dir.list", root, path }),
        requestOptions,
      );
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
        ctx,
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
        ctx,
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
        ctx,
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
      return startSubscription(ctx, "watch", root, { onEvent }, watchOptions);
    },

    watchChanges(root, onSnapshot, watchOptions): Promise<() => void> {
      return startSubscription(ctx, "changes.watch", root, { onSnapshot }, watchOptions);
    },

    setVisible(nextVisible): void {
      if (ctx.visible === nextVisible) return;
      ctx.visible = nextVisible;
      sendVisibility(ctx);
    },

    trackOpenFile(root, path): () => void {
      const checked = validateRelativePath(path);
      if (!checked.ok || checked.path === "" || root.length === 0) {
        return () => {};
      }
      const normalized = checked.path;
      let counts = ctx.openFileCounts.get(root);
      if (!counts) {
        counts = new Map();
        ctx.openFileCounts.set(root, counts);
      }
      const prev = counts.get(normalized) ?? 0;
      counts.set(normalized, prev + 1);
      if (prev === 0) {
        sendOpenFiles(ctx, root);
      }
      let active = true;
      return () => {
        if (!active) return;
        active = false;
        const currentCounts = ctx.openFileCounts.get(root);
        if (!currentCounts) return;
        const current = currentCounts.get(normalized) ?? 0;
        if (current <= 1) {
          currentCounts.delete(normalized);
          if (currentCounts.size === 0) {
            ctx.openFileCounts.delete(root);
          }
          sendOpenFiles(ctx, root);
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
      if (ctx.disposed) return;
      ctx.disposed = true;
      clearReconnectTimer(ctx);
      ctx.connectionSeq += 1;
      ctx.ready = false;
      const activeTransport = ctx.transport;
      ctx.transport = undefined;
      activeTransport?.close();
      failInFlight(ctx, "disconnected", "Files channel client disposed.");
      failQueue(ctx, "disconnected", "Files channel client disposed.");
      failWatches(ctx, "disconnected", "Files channel client disposed.");
      setState(ctx, { status: "closed", endReason: store.getState().endReason });
      store.dispose();
    },
  };
}

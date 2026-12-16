import {
  createDaemonRpcClient,
  FilesService,
  FilesTerminalResolveMode,
  isDaemonRpcError,
  type DaemonRpcClient,
} from "@sigo/daemon-protocol";
import type { Session } from "@sigo/secure-channel";
import { createStore } from "@sigo/state";
import type { TerminalReference } from "@sigo/terminals/contract";

import type { FilesChannelEndReason, FilesRootInfo, FilesTerminalPathTarget } from "../contract.ts";
import {
  FilesClientError,
  type FilesChannelClient,
  type FilesChannelStoreState,
  type FilesDirListReply,
  type FilesOpenFileRootReply,
  type FilesOpenFileRootTarget,
  type FilesOpenSpaceRootTarget,
  type FilesRequestOptions,
  type FilesTerminalResolveOptions,
  type FilesTerminalResolveReply,
} from "./files-channel-client-types.ts";
import {
  mapProtoDirEntry,
  mapProtoRootInfo,
  mapProtoRpcError,
  mapProtoTargetKind,
} from "./proto-files-mappers.ts";
import { runProtoSearch } from "./proto-files-search.ts";
import {
  runProtoReadDiff,
  runProtoReadFile,
  runProtoWatchChanges,
  runProtoWatchRoot,
  type ProtoFilesStreamHost,
} from "./proto-files-streams.ts";

// Generated Protobuf FilesService client implementing `FilesChannelClient` over a mux `Session`
// (ADR-0038, ADR-0039, ADR-0072, SIGO-844, SIGO-858).

export interface ProtoFilesChannelClientOptions {
  /** Resolves an authenticated `Session` (loopback WebSocket, Unix socket, or Noise NK Relay). */
  readonly connect: (signal: AbortSignal) => Promise<Session>;
  /** Close the underlying `Session` when `dispose()` is called (default `false` for shared Relay sessions). */
  readonly closeSessionOnDispose?: boolean | undefined;
  /** Fired when the underlying session closes or a device is revoked. */
  readonly onEnd?: ((reason: FilesChannelEndReason) => void) | undefined;
}

function bindExplicitCancel(
  rpc: DaemonRpcClient,
  operationId: string,
  signal: AbortSignal | undefined,
): () => void {
  if (!signal) return () => {};
  const onAbort = (): void => {
    void rpc
      .unary(FilesService.method.cancelOperation, { operationId }, { priority: "control" })
      .catch(() => {
        // Best-effort server cancellation; mux RESET already aborts the stream.
      });
  };
  signal.addEventListener("abort", onAbort, { once: true });
  return () => signal.removeEventListener("abort", onAbort);
}

/**
 * Create a `FilesChannelClient` backed by Protobuf `sigo.files.v1.FilesService` RPCs over a
 * `@sigo/secure-channel` mux `Session`.
 */
export function createProtoFilesChannelClient(
  options: ProtoFilesChannelClientOptions,
): FilesChannelClient {
  const store = createStore<FilesChannelStoreState>(() => ({
    status: "idle",
    endReason: undefined,
    watchingRoots: new Set(),
  }));

  let activeSession: Session | undefined;
  let activeRpc: DaemonRpcClient | undefined;
  let connectPromise: Promise<{ session: Session; rpc: DaemonRpcClient }> | undefined;
  let disposed = false;
  let opCounter = 0;
  let visible = true;
  const sessionId = `files-session-${Math.random().toString(36).slice(2)}`;
  const watchingRootCounts = new Map<string, number>();
  const openFileCounts = new Map<string, Map<string, number>>();
  const lifetime = new AbortController();

  function syncWatchingRoots(): void {
    const prev = store.getState();
    store.setState({ ...prev, watchingRoots: new Set(watchingRootCounts.keys()) });
  }

  function addWatchingRoot(root: string): () => void {
    watchingRootCounts.set(root, (watchingRootCounts.get(root) ?? 0) + 1);
    syncWatchingRoots();
    let released = false;
    return () => {
      if (released) return;
      released = true;
      const next = (watchingRootCounts.get(root) ?? 1) - 1;
      if (next <= 0) watchingRootCounts.delete(root);
      else watchingRootCounts.set(root, next);
      if (!disposed) syncWatchingRoots();
    };
  }

  function pushOpenFiles(root: string): void {
    if (!activeRpc || disposed) return;
    const paths = [...(openFileCounts.get(root)?.keys() ?? [])].sort();
    void activeRpc
      .unary(FilesService.method.setOpenFiles, { sessionId, root, paths }, { priority: "control" })
      .catch(() => {
        // Non-fatal open-file tracking hint.
      });
  }

  function setStatus(
    status: FilesChannelStoreState["status"],
    endReason?: FilesChannelEndReason,
  ): void {
    const prev = store.getState();
    if (prev.status === status && prev.endReason === endReason) return;
    store.setState({ ...prev, status, endReason });
  }

  function nextOperationId(): string {
    opCounter += 1;
    return `files-op-${opCounter}`;
  }

  async function ensureRpc(): Promise<{ session: Session; rpc: DaemonRpcClient }> {
    if (disposed) {
      throw new FilesClientError("disconnected", "Files channel client disposed.");
    }
    if (activeSession && activeRpc) {
      return { session: activeSession, rpc: activeRpc };
    }
    if (!connectPromise) {
      setStatus("connecting", undefined);
      connectPromise = options
        .connect(lifetime.signal)
        .then((session) => {
          if (disposed) {
            if (options.closeSessionOnDispose) session.close();
            throw new FilesClientError("disconnected", "Files channel client disposed.");
          }
          const rpc = createDaemonRpcClient(session, { acceptServerStreams: false });
          activeSession = session;
          activeRpc = rpc;
          setStatus("open", undefined);
          if (!visible) {
            void rpc
              .unary(
                FilesService.method.setVisibility,
                { sessionId, visible: false },
                { priority: "control" },
              )
              .catch(() => {
                // Best-effort initial visibility sync.
              });
          }
          for (const root of openFileCounts.keys()) {
            pushOpenFiles(root);
          }

          void session.closed.then(() => {
            if (activeSession !== session) return;
            rpc.dispose();
            activeSession = undefined;
            activeRpc = undefined;
            connectPromise = undefined;
            if (!disposed) {
              setStatus("closed", store.getState().endReason);
            }
          });
          return { session, rpc };
        })
        .catch((error: unknown) => {
          connectPromise = undefined;
          if (!disposed) setStatus("closed", store.getState().endReason);
          throw mapProtoRpcError(error);
        });
    }
    return connectPromise;
  }

  function notifyRevokedIfApplicable(error: unknown): void {
    if (isDaemonRpcError(error) && error.domainCode === "device_revoked") {
      setStatus("closed", "access_revoked");
      options.onEnd?.("access_revoked");
    }
  }

  async function runUnary<T>(
    requestOptions: FilesRequestOptions | undefined,
    exec: (rpc: DaemonRpcClient, operationId: string, signal?: AbortSignal) => Promise<T>,
  ): Promise<T> {
    if (requestOptions?.signal?.aborted) {
      throw new FilesClientError("cancelled", "Operation cancelled.");
    }
    const { rpc } = await ensureRpc();
    const operationId = nextOperationId();
    const signal = requestOptions?.signal;
    const unbind = bindExplicitCancel(rpc, operationId, signal);
    try {
      return await exec(rpc, operationId, signal);
    } catch (error) {
      notifyRevokedIfApplicable(error);
      throw mapProtoRpcError(error, signal);
    } finally {
      unbind();
    }
  }

  const streamHost: ProtoFilesStreamHost = {
    ensureRpc,
    nextOperationId,
    sessionId,
    lifetimeSignal: lifetime.signal,
    bindExplicitCancel,
    notifyRevokedIfApplicable,
    addWatchingRoot,
  };

  return {
    openRoot(
      reference: TerminalReference,
      requestOptions?: FilesRequestOptions,
    ): Promise<FilesRootInfo> {
      return runUnary(requestOptions, async (rpc, operationId, signal) => {
        const resp = await rpc.unary(
          FilesService.method.openRoot,
          { reference, operationId },
          { priority: "bulk", ...(signal && { signal }) },
        );
        return mapProtoRootInfo(resp.root);
      });
    },

    openRootForFile(
      target: FilesOpenFileRootTarget,
      requestOptions?: FilesRequestOptions,
    ): Promise<FilesOpenFileRootReply> {
      return runUnary(requestOptions, async (rpc, operationId, signal) => {
        const resp = await rpc.unary(
          FilesService.method.openRootForFile,
          {
            environmentId: target.environmentId,
            coreId: target.coreId,
            path: target.path,
            operationId,
          },
          { priority: "bulk", ...(signal && { signal }) },
        );
        return { root: mapProtoRootInfo(resp.root), relativePath: resp.relativePath };
      });
    },

    openRootForSpace(
      target: FilesOpenSpaceRootTarget,
      requestOptions?: FilesRequestOptions,
    ): Promise<FilesRootInfo> {
      return runUnary(requestOptions, async (rpc, operationId, signal) => {
        const resp = await rpc.unary(
          FilesService.method.openRootForSpace,
          {
            environmentId: target.environmentId,
            coreId: target.coreId,
            spaceId: target.spaceId,
            operationId,
          },
          { priority: "bulk", ...(signal && { signal }) },
        );
        return mapProtoRootInfo(resp.root);
      });
    },

    resolveTerminalPath(
      reference: TerminalReference,
      target: FilesTerminalPathTarget,
      requestOptions?: FilesTerminalResolveOptions,
    ): Promise<FilesTerminalResolveReply> {
      return runUnary(requestOptions, async (rpc, operationId, signal) => {
        const mode =
          requestOptions?.mode === "check"
            ? FilesTerminalResolveMode.CHECK
            : FilesTerminalResolveMode.OPEN;
        const resp = await rpc.unary(
          FilesService.method.resolveTerminalPath,
          {
            reference,
            target: {
              kind: mapProtoTargetKind(target.kind),
              value: target.value,
              rawValue: target.rawValue ?? "",
              directoryUri: target.kind === "relative" ? target.directoryUri : "",
            },
            mode,
            operationId,
          },
          { priority: "bulk", ...(signal && { signal }) },
        );
        if (!resp.found) return { found: false };
        return {
          found: true,
          ...(resp.root !== undefined && { root: mapProtoRootInfo(resp.root) }),
          ...(resp.relativePath.length > 0 && { relativePath: resp.relativePath }),
          ...(resp.matchedLiteral && { matchedLiteral: true }),
        };
      });
    },

    listDir(
      root: string,
      path: string,
      requestOptions?: FilesRequestOptions,
    ): Promise<FilesDirListReply> {
      return runUnary(requestOptions, async (rpc, operationId, signal) => {
        const resp = await rpc.unary(
          FilesService.method.listDir,
          { root, path, operationId },
          { priority: "bulk", ...(signal && { signal }) },
        );
        return {
          root: resp.root,
          path: resp.path,
          entries: resp.entries.map(mapProtoDirEntry),
          truncated: resp.truncated,
        };
      });
    },

    readFile(root, path, requestOptions) {
      return runProtoReadFile(streamHost, root, path, requestOptions);
    },

    readDiff(root, path, requestOptions) {
      return runProtoReadDiff(streamHost, root, path, requestOptions);
    },

    search(root, query, requestOptions) {
      return runProtoSearch(streamHost, root, query, requestOptions);
    },

    watchRoot(root, onEvent, watchOptions) {
      return runProtoWatchRoot(streamHost, root, onEvent, watchOptions);
    },

    watchChanges(root, onSnapshot, watchOptions) {
      return runProtoWatchChanges(streamHost, root, onSnapshot, watchOptions);
    },

    setVisible(nextVisible: boolean): void {
      if (visible === nextVisible) return;
      visible = nextVisible;
      if (!activeRpc || disposed) return;
      void activeRpc
        .unary(
          FilesService.method.setVisibility,
          { sessionId, visible: nextVisible },
          { priority: "control" },
        )
        .catch(() => {
          // Best-effort visibility hint.
        });
    },

    trackOpenFile(root: string, path: string): () => void {
      let counts = openFileCounts.get(root);
      if (!counts) {
        counts = new Map();
        openFileCounts.set(root, counts);
      }
      counts.set(path, (counts.get(path) ?? 0) + 1);
      pushOpenFiles(root);
      let untracked = false;
      return () => {
        if (untracked) return;
        untracked = true;
        const map = openFileCounts.get(root);
        if (!map) return;
        const next = (map.get(path) ?? 1) - 1;
        if (next <= 0) map.delete(path);
        else map.set(path, next);
        if (map.size === 0) openFileCounts.delete(root);
        pushOpenFiles(root);
      };
    },

    store,
    isWatchingRoot: (root: string) => (watchingRootCounts.get(root) ?? 0) > 0,
    getState: store.getState,
    subscribe: store.subscribe,

    dispose(): void {
      if (disposed) return;
      disposed = true;
      lifetime.abort();
      activeRpc?.dispose();
      if (options.closeSessionOnDispose) {
        activeSession?.close();
      }
      activeRpc = undefined;
      activeSession = undefined;
      connectPromise = undefined;
      setStatus("closed", store.getState().endReason);
      store.dispose();
    },
  };
}

export { mapProtoDiffHunk, mapProtoFileDiffMeta } from "./proto-files-mappers.ts";

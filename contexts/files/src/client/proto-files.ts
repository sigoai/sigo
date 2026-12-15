import {
  createDaemonRpcClient,
  FilesFileReadPurpose,
  FilesService,
  FilesTerminalResolveMode,
  isDaemonRpcError,
  type DaemonRpcClient,
} from "@sigo/daemon-protocol";
import type { Session } from "@sigo/secure-channel";
import { createStore } from "@sigo/state";
import type { TerminalReference } from "@sigo/terminals/contract";

import type {
  FilesChannelEndReason,
  FilesFileReadMeta,
  FilesRootInfo,
  FilesTerminalPathTarget,
} from "../contract.ts";
import {
  FilesClientError,
  type FilesChannelClient,
  type FilesChannelStoreState,
  type FilesDirListReply,
  type FilesFileReadOptions,
  type FilesFileReadReply,
  type FilesOpenFileRootReply,
  type FilesOpenFileRootTarget,
  type FilesOpenSpaceRootTarget,
  type FilesRequestOptions,
  type FilesTerminalResolveOptions,
  type FilesTerminalResolveReply,
} from "./files-channel-client-types.ts";
import {
  concatReadChunks,
  mapProtoDirEntry,
  mapProtoFileReadMeta,
  mapProtoRootInfo,
  mapProtoRpcError,
  mapProtoTargetKind,
} from "./proto-files-mappers.ts";

// Generated Protobuf FilesService client implementing `FilesChannelClient` over a mux `Session`
// (ADR-0038, ADR-0039, ADR-0072, SIGO-844).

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
  const lifetime = new AbortController();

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

    async readFile(
      root: string,
      path: string,
      requestOptions?: FilesFileReadOptions,
    ): Promise<FilesFileReadReply> {
      if (requestOptions?.signal?.aborted) {
        throw new FilesClientError("cancelled", "Operation cancelled.");
      }
      const { rpc } = await ensureRpc();
      const operationId = nextOperationId();
      const signal = requestOptions?.signal;
      const unbind = bindExplicitCancel(rpc, operationId, signal);

      try {
        const stream = rpc.serverStream(
          FilesService.method.readFile,
          {
            root,
            path,
            maxBytes: requestOptions?.maxBytes ?? 0,
            hasMaxBytes: requestOptions?.maxBytes !== undefined,
            purpose:
              requestOptions?.purpose === "prefetch"
                ? FilesFileReadPurpose.PREFETCH
                : FilesFileReadPurpose.OPEN,
            operationId,
          },
          { priority: "bulk", ...(signal && { signal }) },
        );

        let meta: FilesFileReadMeta | undefined;
        let partial = false;
        let expectedSeq = 0;
        let totalBytes = 0;
        const chunks: Uint8Array[] = [];

        for await (const response of stream) {
          if (response.frame.case === "meta") {
            meta = mapProtoFileReadMeta(response.frame.value.meta);
            partial = response.frame.value.partial;
            requestOptions?.onMeta?.(meta);
          } else if (response.frame.case === "chunk") {
            if (!meta) {
              throw new FilesClientError("protocol_error", "Received chunk before file meta.");
            }
            const chunk = response.frame.value;
            if (chunk.seq !== expectedSeq) {
              throw new FilesClientError("protocol_error", "Out-of-order file read chunk.");
            }
            expectedSeq += 1;
            totalBytes += chunk.data.byteLength;
            chunks.push(chunk.data);
            requestOptions?.onChunk?.(chunk.data, chunk.seq);
          }
        }

        if (!meta) {
          throw new FilesClientError("protocol_error", "File read stream ended without metadata.");
        }
        return {
          meta,
          bytes: concatReadChunks(chunks, totalBytes),
          partial,
        };
      } catch (error) {
        notifyRevokedIfApplicable(error);
        throw mapProtoRpcError(error, signal);
      } finally {
        unbind();
      }
    },

    readDiff() {
      return Promise.reject(
        new FilesClientError("unavailable", "file.diff is not available on FilesService yet."),
      );
    },

    search() {
      return Promise.reject(
        new FilesClientError("unavailable", "search is not available on FilesService yet."),
      );
    },

    watchRoot() {
      return Promise.reject(
        new FilesClientError("unavailable", "watch is not available on FilesService yet."),
      );
    },

    watchChanges() {
      return Promise.reject(
        new FilesClientError("unavailable", "changes.watch is not available on FilesService yet."),
      );
    },

    store,
    isWatchingRoot: () => false,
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

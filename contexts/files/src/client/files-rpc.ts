import {
  FilesService,
  FilesTerminalResolveMode,
  isDaemonRpcError,
  type DaemonRpcClient,
} from "@sigo/daemon-protocol";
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
} from "./files-client-types.ts";
import {
  mapProtoDirEntry,
  mapProtoRootInfo,
  mapProtoRpcError,
  mapProtoTargetKind,
} from "./files-codec.ts";
import { searchFiles } from "./files-rpc-search.ts";
import { readDiff, readFile, type FilesRpcHost } from "./files-rpc-streams.ts";
import { watchChanges, watchRoot } from "./files-rpc-watch.ts";

export interface FilesClientOptions {
  /** The Environment's shared RPC client; the first file operation opens its channel. */
  readonly rpc: DaemonRpcClient;
  /** Fired when the Host daemon reports that this device was revoked. */
  readonly onEnd?: ((reason: FilesChannelEndReason) => void) | undefined;
}

/** Files client for one Environment, over `FilesService`. */
export function createFilesClient({ rpc, onEnd }: FilesClientOptions): FilesChannelClient {
  const store = createStore<FilesChannelStoreState>(() => ({
    status: "idle",
    endReason: undefined,
    watchingRoots: new Set(),
  }));

  let started = false;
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

  /** Hints only follow a file operation: a hidden page or a tracked file never opens the channel itself. */
  function pushOpenFiles(root: string): void {
    if (!started || disposed) return;
    const paths = [...(openFileCounts.get(root)?.keys() ?? [])].sort();
    void rpc
      .unary(FilesService.method.setOpenFiles, { sessionId, root, paths }, { priority: "control" })
      .catch(() => {
        // Non-fatal open-file tracking hint.
      });
  }

  function pushVisibility(): void {
    if (!started || disposed) return;
    void rpc
      .unary(FilesService.method.setVisibility, { sessionId, visible }, { priority: "control" })
      .catch(() => {
        // Best-effort visibility hint.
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
    return `${sessionId}-op-${opCounter}`;
  }

  function start(): DaemonRpcClient {
    if (disposed) throw new FilesClientError("disconnected", "Files channel client disposed.");
    if (started) return rpc;
    started = true;
    setStatus("open");
    if (!visible) pushVisibility();
    for (const root of openFileCounts.keys()) pushOpenFiles(root);
    return rpc;
  }

  function bindExplicitCancel(operationId: string, signal: AbortSignal | undefined): () => void {
    if (!signal) return () => {};
    const onAbort = (): void => {
      void rpc
        .unary(FilesService.method.cancelOperation, { operationId }, { priority: "control" })
        .catch(() => {
          // Best-effort server cancellation; resetting the stream already aborts it.
        });
    };
    signal.addEventListener("abort", onAbort, { once: true });
    return () => signal.removeEventListener("abort", onAbort);
  }

  function notifyRevokedIfApplicable(error: unknown): void {
    if (isDaemonRpcError(error) && error.domainCode === "device_revoked") {
      setStatus("closed", "access_revoked");
      onEnd?.("access_revoked");
    }
  }

  const runOperation: FilesRpcHost["runOperation"] = async (requestOptions, exec) => {
    if (requestOptions?.signal?.aborted) {
      throw new FilesClientError("cancelled", "Operation cancelled.");
    }
    start();
    const operationId = nextOperationId();
    const signal = requestOptions?.signal
      ? AbortSignal.any([lifetime.signal, requestOptions.signal])
      : lifetime.signal;
    const unbind = bindExplicitCancel(operationId, requestOptions?.signal);
    try {
      return await exec(rpc, operationId, signal);
    } catch (error) {
      notifyRevokedIfApplicable(error);
      throw mapProtoRpcError(error, signal);
    } finally {
      unbind();
    }
  };

  const host: FilesRpcHost = {
    runOperation,
    start,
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
      return runOperation(requestOptions, async (rpc, operationId, signal) => {
        const resp = await rpc.unary(
          FilesService.method.openRoot,
          { reference, operationId },
          { priority: "bulk", signal },
        );
        return mapProtoRootInfo(resp.root);
      });
    },

    openRootForFile(
      target: FilesOpenFileRootTarget,
      requestOptions?: FilesRequestOptions,
    ): Promise<FilesOpenFileRootReply> {
      return runOperation(requestOptions, async (rpc, operationId, signal) => {
        const resp = await rpc.unary(
          FilesService.method.openRootForFile,
          {
            environmentId: target.environmentId,
            coreId: target.coreId,
            path: target.path,
            operationId,
          },
          { priority: "bulk", signal },
        );
        return { root: mapProtoRootInfo(resp.root), relativePath: resp.relativePath };
      });
    },

    openRootForSpace(
      target: FilesOpenSpaceRootTarget,
      requestOptions?: FilesRequestOptions,
    ): Promise<FilesRootInfo> {
      return runOperation(requestOptions, async (rpc, operationId, signal) => {
        const resp = await rpc.unary(
          FilesService.method.openRootForSpace,
          {
            environmentId: target.environmentId,
            coreId: target.coreId,
            spaceId: target.spaceId,
            operationId,
          },
          { priority: "bulk", signal },
        );
        return mapProtoRootInfo(resp.root);
      });
    },

    resolveTerminalPath(
      reference: TerminalReference,
      target: FilesTerminalPathTarget,
      requestOptions?: FilesTerminalResolveOptions,
    ): Promise<FilesTerminalResolveReply> {
      return runOperation(requestOptions, async (rpc, operationId, signal) => {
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
          { priority: "bulk", signal },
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
      return runOperation(requestOptions, async (rpc, operationId, signal) => {
        const resp = await rpc.unary(
          FilesService.method.listDir,
          { root, path, operationId },
          { priority: "bulk", signal },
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
      return readFile(host, root, path, requestOptions);
    },

    readDiff(root, path, requestOptions) {
      return readDiff(host, root, path, requestOptions);
    },

    search(root, query, requestOptions) {
      return searchFiles(host, root, query, requestOptions);
    },

    watchRoot(root, onEvent, watchOptions) {
      return watchRoot(host, root, onEvent, watchOptions);
    },

    watchChanges(root, onSnapshot, watchOptions) {
      return watchChanges(host, root, onSnapshot, watchOptions);
    },

    setVisible(nextVisible: boolean): void {
      if (visible === nextVisible) return;
      visible = nextVisible;
      pushVisibility();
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
      setStatus("closed", store.getState().endReason);
      store.dispose();
    },
  };
}

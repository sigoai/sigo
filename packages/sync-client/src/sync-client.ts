import type { SyncMutateInput, SyncMutateOutput, SyncQueryInput } from "./protocol.ts";
import type {
  OpenSyncSessionOptions,
  SyncCollection,
  SyncCollectionDescriptor,
  SyncSession,
  SyncStoragePort,
} from "./sync-client-types.ts";
import { createTypedFacade } from "./sync-collection-facade.ts";
import { createInternalCollection } from "./sync-collection-state.ts";
import type { InternalCollectionState } from "./sync-collections.ts";
import {
  createIndexedDbSyncStorage,
  readGlobalIndexedDb,
  type SyncIndexedDbStore,
} from "./sync-idb.ts";
import {
  classifySyncMutationRejection,
  createMemoryOutboxStorage,
  createSyncOutboxStore,
  SyncMutationRejectedError,
  type SyncClientMutateInput,
  type SyncOutboxStore,
} from "./sync-outbox.ts";
import { rememberSyncReplica, syncDbName } from "./sync-scope.ts";
import { createSyncRuntime, type SyncSessionRuntime } from "./sync-session-runtime.ts";
import { DEFAULT_RECONNECT_BASE_MS, DEFAULT_RECONNECT_MAX_MS } from "./sync-transport.ts";
import { createSyncTabCoordinator, type SyncTabCoordinator } from "./tab-coordinator.ts";

// Headless Sync client (ADR-0059, SIGO-649, SIGO-650).
// Wraps TanStack DB + IndexedDB persistence + `@tanstack/offline-transactions` outbox + multi-tab coordination
// behind a narrow collection & session interface so callers never import TanStack DB directly.
//
// Split by responsibility: collection descriptors and facades (sync-collections.ts,
// sync-collection-state.ts, sync-collection-facade.ts), transport
// (sync-transport.ts), and the session collaborators (sync-session-*.ts).

export type {
  OpenSyncSessionOptions,
  SyncCollection,
  SyncCollectionDescriptor,
  SyncCollectionEntry,
  SyncConnectWebSocket,
  SyncOutboxPort,
  SyncProgress,
  SyncSession,
  SyncStatus,
  SyncStoragePort,
  SyncWebSocket,
} from "./sync-client-types.ts";
export { defineSyncCollection, type InternalCollectionState } from "./sync-collections.ts";
export { getInternalTanStackCollection, isSyncCollectionReady } from "./sync-collection-facade.ts";

/**
 * Opens a local-first Sync session backed by TanStack DB, IndexedDB persistence,
 * a `@tanstack/offline-transactions` outbox, and multi-tab leader coordination.
 */
export function openSyncSession(options: OpenSyncSessionOptions): SyncSession {
  const { scope } = options;
  const dbName = options.replica?.dbName ?? syncDbName(scope);
  const autoReconnect = options.autoReconnect ?? true;
  const reconnectBaseDelayMs = options.reconnectBaseDelayMs ?? DEFAULT_RECONNECT_BASE_MS;
  const reconnectMaxDelayMs = options.reconnectMaxDelayMs ?? DEFAULT_RECONNECT_MAX_MS;

  // Resolve IndexedDB storage unless explicitly disabled (`indexedDB: null`) or custom `storage` injected.
  let idbStore: SyncIndexedDbStore | null = null;
  if (!options.storage && options.indexedDB !== null) {
    const factory = options.indexedDB ?? readGlobalIndexedDb();
    if (factory) {
      idbStore = createIndexedDbSyncStorage({
        ...options.replica,
        scopeId: scope.id,
        dbName,
        indexedDB: factory,
      });
      if (dbName === syncDbName(scope)) rememberSyncReplica(scope);
    }
  }
  const storage: SyncStoragePort | null = options.storage ?? idbStore;
  const outboxStore: SyncOutboxStore = createSyncOutboxStore(
    idbStore ? idbStore.outboxStorage : createMemoryOutboxStorage(),
  );

  const collectionsByName = new Map<string, InternalCollectionState>();

  let resolveLocalReady!: () => void;
  let localReadySettled = false;
  const localReady = new Promise<void>((resolve) => {
    resolveLocalReady = () => {
      if (localReadySettled) return;
      localReadySettled = true;
      resolve();
    };
  });

  let resolveReady!: () => void;
  let rejectReady!: (error: unknown) => void;
  let readySettled = false;
  const ready = new Promise<void>((resolve, reject) => {
    resolveReady = () => {
      if (readySettled) return;
      readySettled = true;
      resolve();
    };
    rejectReady = (error) => {
      if (readySettled) return;
      readySettled = true;
      reject(error);
    };
  });
  // Prevent unhandled rejection noise if caller only observes status / localReady (e.g. revoked on boot).
  ready.catch(() => undefined);

  const runtime: SyncSessionRuntime = createSyncRuntime({
    options,
    autoReconnect,
    reconnectBaseDelayMs,
    reconnectMaxDelayMs,
    channelName: dbName,
    collectionsByName,
    storage,
    outboxStore,
    idbStore,
    localReady,
    ready,
    resolveLocalReady,
    resolveReady,
    rejectReady,
  });

  for (const entry of options.collections) {
    collectionsByName.set(
      entry.name,
      createInternalCollection(dbName, entry, (notify) => runtime.notifyCollection(notify)),
    );
  }

  async function start(): Promise<void> {
    await runtime.hydrateFromStorage();
    if (runtime.closed || runtime.revoked) return;

    if (idbStore && options.broadcastChannel !== null) {
      const coordinator: SyncTabCoordinator = createSyncTabCoordinator({
        channelName: runtime.channelName,
        idbStore,
        ...(options.broadcastChannel !== undefined && {
          broadcastChannelFactory: options.broadcastChannel,
        }),
        ...(options.leaderLeaseMs !== undefined && { leaseMs: options.leaderLeaseMs }),
        ...(options.leaderHeartbeatMs !== undefined && { heartbeatMs: options.leaderHeartbeatMs }),
        onMessage: (message) => runtime.handleTabMessage(message),
        onLeadershipChange: (nextLeader) => {
          if (runtime.closed || runtime.revoked) return;
          runtime.leader = nextLeader;
          runtime.notifySession();
          if (nextLeader) {
            void runtime.hydrateFromStorage().then(() => {
              void runtime.connectLeaderSocket();
            });
          } else if (runtime.activeSocket) {
            try {
              runtime.activeSocket.close(1000, "leadership_lost");
            } catch {
              // Ignore close errors.
            }
            runtime.activeSocket = null;
            runtime.activeRpcClient = null;
          }
        },
      });
      runtime.tabCoordinator = coordinator;
      runtime.leader = await coordinator.start();
      runtime.notifySession();
      if (runtime.closed || runtime.revoked) return;
      if (!runtime.leader) return;
    }

    await runtime.connectLeaderSocket();
  }

  void start();

  const handleBrowserOffline = () => {
    if (runtime.closed || runtime.revoked || !runtime.leader) return;
    runtime.clearTimers();
    const staleSocket = runtime.activeSocket;
    runtime.activeSocket = null;
    runtime.activeRpcClient = null;
    runtime.setStatus("disconnected");
    if (staleSocket) {
      try {
        staleSocket.close(1000, "offline");
      } catch {
        // Ignore close errors when the browser drops network connectivity.
      }
    }
  };
  const maybeTarget = globalThis as {
    readonly addEventListener?: ((type: string, listener: () => void) => void) | undefined;
    readonly removeEventListener?: ((type: string, listener: () => void) => void) | undefined;
  };
  const offlineEventTarget =
    typeof maybeTarget.addEventListener === "function" &&
    typeof maybeTarget.removeEventListener === "function"
      ? {
          addEventListener: maybeTarget.addEventListener.bind(globalThis),
          removeEventListener: maybeTarget.removeEventListener.bind(globalThis),
        }
      : null;
  if (offlineEventTarget) {
    offlineEventTarget.addEventListener("offline", handleBrowserOffline);
  }

  async function mutateOverHttp(input: SyncMutateInput): Promise<SyncMutateOutput> {
    const client = options.transport.createHttpClient();
    return await client.mutate(input);
  }

  return {
    scopeId: scope.id,
    localReady,
    ready,
    getStatus: () => runtime.status,
    getSeq: () => runtime.seq,
    getScopeKey: () => runtime.scopeKey,
    getRole: () => runtime.role,
    getPendingCount: () => (options.outbox ? options.outbox.pendingCount() : runtime.pendingCount),
    isLeader: () => runtime.leader,
    getCollection<T extends Record<string, unknown>>(
      descriptor: SyncCollectionDescriptor<T>,
    ): SyncCollection<T> {
      let entry = collectionsByName.get(descriptor.name);
      if (!entry) {
        entry = createInternalCollection(dbName, descriptor, (notify) =>
          runtime.notifyCollection(notify),
        );
        collectionsByName.set(descriptor.name, entry);
      }
      const target = entry;
      return descriptor.getCachedFacade
        ? descriptor.getCachedFacade(target, () => createTypedFacade(target, descriptor))
        : createTypedFacade(target, descriptor);
    },
    async mutate(input: SyncClientMutateInput): Promise<SyncMutateOutput> {
      if (runtime.closed || runtime.revoked) {
        throw new Error("Sync session is closed.");
      }
      const optimisticOps = input.optimistic ?? [];
      // Apply optimistic updates synchronously in the same tick before any await.
      runtime.applyOptimisticOps(input.mutationId, optimisticOps);

      // Honor explicit custom outbox port if provided.
      if (options.outbox) {
        try {
          const ack = await options.outbox.enqueue(input, (wire) => runtime.sendOverSocket(wire));
          const changes = ack.deduplicated && ack.seq <= runtime.seq ? [] : ack.changes;
          runtime.applyMutationAck(input.mutationId, changes);
          for (const change of changes) {
            if (storage) {
              await runtime.enqueueStorageWrite(() =>
                storage.saveDelta({ seq: change.seq, change }),
              );
            }
          }
          if (ack.seq > runtime.seq) {
            runtime.seq = ack.seq;
            runtime.notifySession();
          }
          return ack;
        } catch (error) {
          runtime.clearOptimisticEverywhere(input.mutationId);
          const rejection = classifySyncMutationRejection(options.permanentRejectionCodes, error, {
            mutationId: input.mutationId,
            type: input.type,
            payload: input.payload,
          });
          if (rejection) {
            runtime.emitRejection(rejection);
            throw new SyncMutationRejectedError(rejection);
          }
          throw error;
        }
      }

      // Built-in persistent `@tanstack/offline-transactions` outbox.
      const completionPromise = new Promise<SyncMutateOutput>((resolve, reject) => {
        runtime.mutationWaiters.set(input.mutationId, { resolve, reject });
      });
      // Closing can reject the waiter before the durable enqueue completes.
      completionPromise.catch(() => undefined);

      try {
        await outboxStore.enqueue(input);
      } catch (error) {
        runtime.mutationWaiters.delete(input.mutationId);
        runtime.clearOptimisticEverywhere(input.mutationId);
        throw error;
      }
      if (runtime.closed || runtime.revoked) return completionPromise;
      const count = await outboxStore.count();
      if (runtime.closed || runtime.revoked) return completionPromise;
      runtime.setPendingCount(count);
      runtime.tabCoordinator?.broadcast({
        type: "outbox_enqueued",
        senderId: runtime.tabCoordinator.tabId,
        mutationId: input.mutationId,
        optimistic: [...optimisticOps],
        pendingCount: count,
      });

      if (runtime.leader) {
        void runtime.drainOutbox();
      }
      return completionPromise;
    },
    mutateOverHttp,
    async query(input: SyncQueryInput): Promise<unknown> {
      if (runtime.activeRpcClient) {
        const response = await runtime.activeRpcClient.query(input);
        return response.result;
      }
      const httpClient = options.transport.createHttpClient();
      const response = await httpClient.query(input);
      return response.result;
    },
    reconnect(): void {
      if (runtime.closed || runtime.revoked || !runtime.leader) return;
      runtime.clearTimers();
      runtime.reconnectAttempt = 0;
      if (runtime.activeSocket && runtime.status === "synced") {
        void outboxStore
          .resetRetryDelays()
          .then(() => runtime.drainOutbox())
          .catch(() => undefined);
        return;
      }
      void runtime.connectLeaderSocket();
    },
    waitForOutboxIdle(): Promise<void> {
      if (runtime.pendingCount === 0 && !runtime.draining) {
        return runtime.storageQueue;
      }
      return new Promise<void>((resolve) => {
        runtime.idleWaiters.add(resolve);
      });
    },
    async purgeLocalReplica(): Promise<void> {
      await runtime.handleRevoked("local_purge");
    },
    onMutationRejected(listener) {
      runtime.rejectionListeners.add(listener);
      return () => {
        runtime.rejectionListeners.delete(listener);
      };
    },
    subscribe(listener): () => void {
      runtime.sessionListeners.add(listener);
      return () => {
        runtime.sessionListeners.delete(listener);
      };
    },
    close(): void {
      if (runtime.closed) return;
      runtime.closed = true;
      if (offlineEventTarget) {
        offlineEventTarget.removeEventListener("offline", handleBrowserOffline);
      }
      runtime.clearTimers();
      runtime.setStatus("closed");
      const closeError = new Error("Sync session closed.");
      runtime.rejectReady(closeError);
      for (const [, waiter] of runtime.mutationWaiters) {
        waiter.reject(closeError);
      }
      runtime.mutationWaiters.clear();
      for (const resolve of runtime.idleWaiters) resolve();
      runtime.idleWaiters.clear();

      if (runtime.activeSocket) {
        try {
          runtime.activeSocket.close(1000, "client_closed");
        } catch {
          // Ignore close errors on an already-terminated socket.
        }
        runtime.activeSocket = null;
        runtime.activeRpcClient = null;
      }
      const coordinatorToDispose = runtime.tabCoordinator;
      runtime.tabCoordinator = null;
      void runtime.storageQueue.finally(async () => {
        if (coordinatorToDispose) {
          await coordinatorToDispose.dispose().catch(() => undefined);
        }
        idbStore?.close();
      });
    },
  };
}

export {
  SyncMutationRejectedError,
  type SyncClientMutateInput,
  type SyncMutationRejection,
  type SyncOptimisticOp,
  type SyncPatchCondition,
} from "./sync-outbox.ts";
export type { SyncPersistedState } from "./sync-idb.ts";
export type { SyncBroadcastChannel, SyncBroadcastChannelFactory } from "./tab-coordinator.ts";

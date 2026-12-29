import type { SyncMutateInput, SyncMutateOutput, SyncQueryInput } from "./protocol.ts";
import type {
  OpenSyncSessionOptions,
  SyncCollection,
  SyncCollectionDescriptor,
  SyncCollectionEntry,
  SyncHttpClient,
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
  SyncMutationNotQueuedError,
  SyncMutationRejectedError,
  type SyncClientMutateInput,
  type SyncOutboxStore,
} from "./sync-outbox.ts";
import { SyncRowError } from "./sync-row-error.ts";
import { rememberSyncReplica, syncDbName } from "./sync-scope.ts";
import { initializeGeneration, refreshGeneration } from "./sync-session-lifecycle.ts";
import { enqueuePersistentMutation } from "./sync-session-outbox.ts";
import {
  findPartition,
  getPartition,
  releasePartitions,
  storeDelta,
} from "./sync-session-partition.ts";
import { finishRemoval } from "./sync-session-removal.ts";
import { createSyncRuntime, type SyncSessionRuntime } from "./sync-session-runtime.ts";
import {
  DEFAULT_RECONNECT_BASE_MS,
  DEFAULT_RECONNECT_MAX_MS,
  untilLost,
} from "./sync-transport.ts";
import { SyncUpgradeRequiredError } from "./sync-upgrade.ts";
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
export {
  definePartitionedSyncCollection,
  defineSyncCollection,
  type InternalCollectionState,
  type SyncPartitionedCollectionDescriptor,
} from "./sync-collections.ts";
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
      rememberSyncReplica(dbName);
    }
  }
  const storage: SyncStoragePort | null = options.storage ?? idbStore;
  const outboxStore: SyncOutboxStore = createSyncOutboxStore(
    idbStore ? idbStore.outboxStorage : createMemoryOutboxStorage(),
    { recovery: options.transport.recovery, contractVersion: options.contractVersion },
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

  const createCollection = (entry: SyncCollectionEntry) => {
    const collection = createInternalCollection(
      dbName,
      entry,
      (notify) => runtime.notifyCollection(notify),
      (partition) => runtime.partitions.has(partition),
    );
    collectionsByName.set(entry.name, collection);
    return collection;
  };
  for (const entry of options.collections) createCollection(entry);

  async function start(): Promise<void> {
    const recovery = options.transport.recovery;
    await initializeGeneration(runtime);
    await runtime.hydrateFromStorage(true);
    if (runtime.closed || runtime.revoked) return;

    if (idbStore && options.broadcastChannel !== null) {
      const coordinator: SyncTabCoordinator = createSyncTabCoordinator({
        channelName: runtime.channelName,
        recovery,
        onNewGeneration: () => {
          void refreshGeneration(runtime).catch(() => undefined);
        },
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
      // Its close event can take minutes on a dead network: free the next attempt now.
      runtime.networkLoss.abort();
      runtime.networkLoss = new AbortController();
      runtime.connecting = false;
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

  /** Runs an HTTP call and stops the session when the Service refuses this contract version. */
  async function overHttp<T>(call: (client: SyncHttpClient) => PromiseLike<T>): Promise<T> {
    try {
      return await call(options.transport.createHttpClient());
    } catch (error) {
      if (error instanceof SyncUpgradeRequiredError) runtime.requireUpgrade(error);
      throw error;
    }
  }

  async function mutateOverHttp(input: SyncMutateInput): Promise<SyncMutateOutput> {
    if (runtime.status === "upgrade-required") throw new SyncUpgradeRequiredError();
    return overHttp((client) => client.mutate(input));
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
      const target = collectionsByName.get(descriptor.name) ?? createCollection(descriptor);
      if (target.entry.partitionOf)
        throw new Error(`Collection "${descriptor.name}" is only read by partition.`);
      const createFacade = () =>
        createTypedFacade(target, descriptor, (error) => {
          // Lists are read while rendering, so report after the current read.
          queueMicrotask(() => {
            if (!runtime.closed && !runtime.revoked) runtime.reportProtocolError(error, "replica");
          });
        });
      return descriptor.getCachedFacade
        ? descriptor.getCachedFacade(target, createFacade)
        : createFacade();
    },
    getPartition: (partition) => getPartition(runtime, partition),
    findPartition: (descriptor, id) => findPartition(runtime, descriptor, id),
    async mutate(input: SyncClientMutateInput): Promise<SyncMutateOutput> {
      if (runtime.closed || runtime.revoked || options.transport.recovery?.resetting) {
        throw new SyncMutationNotQueuedError("Sync session is closed.");
      }
      if (runtime.status === "upgrade-required") throw new SyncUpgradeRequiredError();
      // Honor explicit custom outbox port if provided.
      if (options.outbox) {
        runtime.applyOptimisticOps(input.mutationId, input.optimistic ?? []);
        try {
          const queued = options.outbox.enqueue(input, (wire) => runtime.sendOverSocket(wire));
          input.onQueued?.();
          const ack = await queued;
          const changes = ack.deduplicated && ack.seq <= runtime.seq ? [] : ack.changes;
          runtime.applyMutationAck(input.mutationId, changes);
          await Promise.all(changes.map((change) => storeDelta(runtime, change.seq, change)));
          if (ack.seq > runtime.seq) {
            runtime.seq = ack.seq;
            runtime.notifySession();
          }
          runtime.notifyMutationAcknowledged(input.type, ack);
          return ack;
        } catch (error) {
          if (error instanceof SyncRowError) runtime.failProtocol(error);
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

      return enqueuePersistentMutation(runtime, input);
    },
    mutateOverHttp,
    async query(input: SyncQueryInput): Promise<unknown> {
      if (runtime.activeRpcClient) {
        const response = await untilLost(
          runtime.activeRpcClient.query(input),
          runtime.networkLoss.signal,
        );
        return response.result;
      }
      return (await overHttp((client) => client.query(input))).result;
    },
    reconnect(): void {
      if (runtime.closed || runtime.revoked || !runtime.leader) return;
      if (runtime.halt === "upgrade_required") return;
      runtime.clearTimers();
      runtime.reconnectAttempt = 0;
      runtime.halt = null;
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
    listArchivedMutations: () => outboxStore.listArchived(),
    discardArchivedMutation: (mutationId) => outboxStore.discardArchived(mutationId),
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
      releasePartitions(runtime);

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
      finishRemoval(runtime);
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
  SyncMutationNotQueuedError,
  SyncMutationRejectedError,
  type SyncClientMutateInput,
  type SyncMutationRejection,
  type SyncOptimisticOp,
  type SyncPatchCondition,
} from "./sync-outbox.ts";
export type { SyncPersistedState } from "./sync-idb.ts";
export type { SyncBroadcastChannel, SyncBroadcastChannelFactory } from "./tab-coordinator.ts";

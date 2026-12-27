import type {
  SyncChangeRecord,
  SyncMutateInput,
  SyncMutateOutput,
  SyncEvent,
  SyncRole,
} from "./protocol.ts";
import type {
  OpenSyncSessionOptions,
  SyncRpcClient,
  SyncSession,
  SyncStatus,
  SyncStoragePort,
  SyncWebSocket,
} from "./sync-client-types.ts";
import type { InternalCollectionState, SyncCollectionReload } from "./sync-collections.ts";
import type { SyncIndexedDbStore } from "./sync-idb.ts";
import type { SyncMutationRejection, SyncOptimisticOp, SyncOutboxStore } from "./sync-outbox.ts";
import type { SyncProtocolError, SyncRowError } from "./sync-row-error.ts";
import { connectLeaderSocket, scheduleReconnect } from "./sync-session-connection.ts";
import { failProtocol, reportProtocolError } from "./sync-session-errors.ts";
import { applySyncEvent } from "./sync-session-events.ts";
import {
  enqueueStorageWrite,
  handleRevoked,
  hydrateFromStorage,
  probeAccessRevocation,
} from "./sync-session-lifecycle.ts";
import { drainOutbox, sendOverSocket } from "./sync-session-outbox.ts";
import { handleTabMessage } from "./sync-session-tabs.ts";
import { requireUpgrade, type SyncUpgradeRequiredError } from "./sync-upgrade.ts";
import type { TabSyncMessage, SyncTabCoordinator } from "./tab-coordinator.ts";

// Mutable session state plus the callbacks the split session collaborators share. The session creates
// one runtime; every collaborator reads and writes it through this interface.

export interface MutationWaiter {
  readonly promise: Promise<SyncMutateOutput>;
  readonly resolve: (ack: SyncMutateOutput) => void;
  readonly reject: (error: Error) => void;
}

export interface SyncSessionRuntime {
  readonly options: OpenSyncSessionOptions;
  readonly autoReconnect: boolean;
  readonly reconnectBaseDelayMs: number;
  readonly reconnectMaxDelayMs: number;
  readonly channelName: string;

  readonly collectionsByName: Map<string, InternalCollectionState>;
  readonly storage: SyncStoragePort | null;
  readonly outboxStore: SyncOutboxStore;
  idbStore: SyncIndexedDbStore | null;

  status: SyncStatus;
  seq: number;
  needsCollectionSnapshot: boolean;
  scopeKey: string;
  role: SyncRole | null;
  pendingCount: number;
  leader: boolean;
  activeSocket: SyncWebSocket | null;
  activeRpcClient: SyncRpcClient | null;
  /** Aborted and replaced when the network drops, so nothing keeps waiting for the dead socket. */
  networkLoss: AbortController;
  closed: boolean;
  revoked: boolean;
  /**
   * Why the live sync stopped for good: retrying alone cannot help. An explicit `reconnect()` clears
   * a protocol error; only an updated client clears a required upgrade.
   */
  halt: "protocol_error" | "upgrade_required" | null;
  reconnectAttempt: number;
  reconnectTimer: ReturnType<typeof setTimeout> | null;
  retryDrainTimer: ReturnType<typeof setTimeout> | null;
  connecting: boolean;
  draining: boolean;
  drainRequested: boolean;

  snapshotBuffer: Map<string, Record<string, unknown>[]> | null;
  snapshotSeenIds: Map<string, Set<string>> | null;
  /** Collections that the rest of the snapshot holds, once a first view has what it needs. */
  snapshotDeferred: readonly string[];
  snapshotSeq: number;
  snapshotKey: string;
  snapshotTotal: number;
  snapshotLoaded: number;

  /** Whether this session holds every row, and who waits for that. */
  complete: boolean;
  readonly completeWaiters: Set<() => void>;
  /** The stored rows that are being read, by collection, while newer ones may already arrive. */
  deferredReloads: ReadonlyMap<string, SyncCollectionReload>;
  /** Partitions whose rows are here while others still load. */
  readonly knownPartitions: Set<string>;
  /** Rows that a page waits for. The background load lets them go first. */
  urgentRead: Promise<unknown>;

  /** Set while stored rows wait to leave the device. */
  removalTimer: ReturnType<typeof setTimeout> | null;
  storageQueue: Promise<void>;
  readonly sessionListeners: Set<() => void>;
  pendingCollectionNotifications: Set<() => void> | null;
  readonly rejectionListeners: Set<(rejection: SyncMutationRejection) => void>;
  readonly mutationWaiters: Map<string, MutationWaiter>;
  readonly idleWaiters: Set<() => void>;
  tabCoordinator: SyncTabCoordinator | null;
  readonly localReady: Promise<void>;
  readonly ready: Promise<void>;

  resolveLocalReady(): void;
  resolveReady(): void;
  rejectReady(error: unknown): void;

  notifyCollection(notify: () => void): void;
  batchCollectionChanges(apply: () => void): void;
  notifySession(): void;
  setStatus(next: SyncStatus): void;
  setPendingCount(next: number): void;
  checkIdleWaiters(): void;
  emitRejection(rejection: SyncMutationRejection): void;
  notifyMutationAcknowledged(type: string, ack: SyncMutateOutput): void;
  clearTimers(): void;
  applyOptimisticOps(mutationId: string, ops: readonly SyncOptimisticOp[]): void;
  clearOptimisticEverywhere(mutationId: string): void;
  applyMutationAck(mutationId: string, changes: readonly SyncChangeRecord[]): void;
  enqueueStorageWrite(task: () => Promise<void>): Promise<void>;
  /** `opening` is the first load of a session, before it hears from other tabs or the Service. */
  hydrateFromStorage(opening?: boolean): Promise<void>;
  handleRevoked(reason: string, fromPeerTab?: boolean): Promise<void>;
  reportProtocolError(error: SyncRowError, source: SyncProtocolError["source"]): void;
  failProtocol(error: SyncRowError): void;
  requireUpgrade(error: SyncUpgradeRequiredError): void;
  probeAccessRevocation(): Promise<boolean>;
  scheduleReconnect(): void;
  sendOverSocket(input: SyncMutateInput): Promise<SyncMutateOutput>;
  drainOutbox(): Promise<void>;
  connectLeaderSocket(): Promise<void>;
  handleTabMessage(message: TabSyncMessage): void;
  applyEvent(event: SyncEvent): void;
}

export interface SyncRuntimeInit {
  readonly options: OpenSyncSessionOptions;
  readonly autoReconnect: boolean;
  readonly reconnectBaseDelayMs: number;
  readonly reconnectMaxDelayMs: number;
  readonly channelName: string;
  readonly collectionsByName: Map<string, InternalCollectionState>;
  readonly storage: SyncSessionRuntime["storage"];
  readonly outboxStore: SyncOutboxStore;
  readonly idbStore: SyncIndexedDbStore | null;
  readonly localReady: Promise<void>;
  readonly ready: Promise<void>;
  readonly resolveLocalReady: () => void;
  readonly resolveReady: () => void;
  readonly rejectReady: (error: unknown) => void;
}

export function createSyncRuntime(init: SyncRuntimeInit): SyncSessionRuntime {
  const runtime: SyncSessionRuntime = {
    ...init,
    status: "connecting",
    seq: 0,
    needsCollectionSnapshot: false,
    scopeKey: "",
    role: null,
    pendingCount: 0,
    leader: true,
    activeSocket: null,
    activeRpcClient: null,
    networkLoss: new AbortController(),
    closed: false,
    revoked: false,
    halt: null,
    reconnectAttempt: 0,
    reconnectTimer: null,
    retryDrainTimer: null,
    connecting: false,
    draining: false,
    drainRequested: false,
    snapshotBuffer: null,
    snapshotSeenIds: null,
    snapshotDeferred: [],
    snapshotSeq: 0,
    snapshotKey: "",
    snapshotTotal: 0,
    snapshotLoaded: 0,
    complete: false,
    completeWaiters: new Set(),
    deferredReloads: new Map(),
    knownPartitions: new Set(),
    urgentRead: Promise.resolve(),
    removalTimer: null,
    storageQueue: Promise.resolve(),
    sessionListeners: new Set(),
    pendingCollectionNotifications: null,
    rejectionListeners: new Set(
      init.options.onMutationRejected ? [init.options.onMutationRejected] : [],
    ),
    mutationWaiters: new Map(),
    idleWaiters: new Set(),
    tabCoordinator: null,

    notifyCollection(notify) {
      notifyCollection(runtime, notify);
    },
    batchCollectionChanges(apply) {
      batchCollectionChanges(runtime, apply);
    },
    notifySession() {
      for (const listener of runtime.sessionListeners) listener();
    },
    setStatus(next) {
      setStatus(runtime, next);
    },
    setPendingCount(next) {
      setPendingCount(runtime, next);
    },
    checkIdleWaiters() {
      checkIdleWaiters(runtime);
    },
    emitRejection(rejection) {
      emitRejection(runtime, rejection);
    },
    notifyMutationAcknowledged(type, ack) {
      const listener = runtime.options.onMutationAcknowledged;
      if (!listener) return;
      queueMicrotask(() => {
        if (!runtime.closed && !runtime.revoked) listener(type, ack);
      });
    },
    clearTimers() {
      clearTimers(runtime);
    },
    applyOptimisticOps(mutationId, ops) {
      applyOptimisticOps(runtime, mutationId, ops);
    },
    clearOptimisticEverywhere(mutationId) {
      clearOptimisticEverywhere(runtime, mutationId);
    },
    applyMutationAck(mutationId, changes) {
      applyMutationAck(runtime, mutationId, changes);
    },
    enqueueStorageWrite(task) {
      return enqueueStorageWrite(runtime, task);
    },
    hydrateFromStorage(opening) {
      return hydrateFromStorage(runtime, opening);
    },
    handleRevoked(reason, fromPeerTab) {
      return handleRevoked(runtime, reason, fromPeerTab);
    },
    reportProtocolError(error, source) {
      reportProtocolError(runtime, error, source);
    },
    failProtocol(error) {
      failProtocol(runtime, error);
    },
    requireUpgrade(error) {
      requireUpgrade(runtime, error);
    },
    probeAccessRevocation() {
      return probeAccessRevocation(runtime);
    },
    scheduleReconnect() {
      scheduleReconnect(runtime);
    },
    sendOverSocket(input) {
      return sendOverSocket(runtime, input);
    },
    drainOutbox() {
      return drainOutbox(runtime);
    },
    connectLeaderSocket() {
      return connectLeaderSocket(runtime);
    },
    handleTabMessage(message) {
      handleTabMessage(runtime, message);
    },
    applyEvent(event) {
      applySyncEvent(runtime, event);
    },
  };
  return runtime;
}

function notifyCollection(runtime: SyncSessionRuntime, notify: () => void): void {
  if (runtime.pendingCollectionNotifications) {
    runtime.pendingCollectionNotifications.add(notify);
    return;
  }
  notify();
}

function batchCollectionChanges(runtime: SyncSessionRuntime, apply: () => void): void {
  if (runtime.pendingCollectionNotifications) {
    apply();
    return;
  }
  const notifications = new Set<() => void>();
  runtime.pendingCollectionNotifications = notifications;
  try {
    apply();
  } finally {
    runtime.pendingCollectionNotifications = null;
    for (const notify of notifications) notify();
  }
}

function setStatus(runtime: SyncSessionRuntime, next: SyncStatus): void {
  if (runtime.status === next) return;
  if (runtime.revoked && next !== "revoked" && next !== "closed") return;
  if (runtime.status === "upgrade-required" && next !== "revoked" && next !== "closed") return;
  // Losing or retrying the connection does not resolve a protocol error; only a completed sync does.
  if (runtime.status === "error" && (next === "connecting" || next === "disconnected")) return;
  runtime.status = next;
  runtime.options.onStatusChange?.(next);
  runtime.notifySession();
  if (runtime.leader && runtime.tabCoordinator && next !== "closed" && next !== "revoked") {
    runtime.tabCoordinator.broadcast({
      type: "leader_state",
      senderId: runtime.tabCoordinator.tabId,
      status: next,
      seq: runtime.seq,
      scopeKey: runtime.scopeKey,
      role: runtime.role,
      pendingCount: runtime.pendingCount,
    });
  }
}

function setPendingCount(runtime: SyncSessionRuntime, next: number): void {
  const normalized = Math.max(0, next);
  if (runtime.pendingCount === normalized) {
    if (normalized === 0) runtime.checkIdleWaiters();
    return;
  }
  runtime.pendingCount = normalized;
  runtime.options.onPendingCountChange?.(normalized);
  runtime.notifySession();
  if (normalized === 0) runtime.checkIdleWaiters();
}

function checkIdleWaiters(runtime: SyncSessionRuntime): void {
  if (runtime.pendingCount > 0 || runtime.draining) return;
  if (runtime.idleWaiters.size === 0) return;
  const waiting = [...runtime.idleWaiters];
  runtime.idleWaiters.clear();
  void runtime.storageQueue.then(() => {
    for (const resolve of waiting) resolve();
  });
}

function emitRejection(runtime: SyncSessionRuntime, rejection: SyncMutationRejection): void {
  for (const listener of runtime.rejectionListeners) {
    listener(rejection);
  }
}

function clearTimers(runtime: SyncSessionRuntime): void {
  if (runtime.reconnectTimer !== null) {
    clearTimeout(runtime.reconnectTimer);
    runtime.reconnectTimer = null;
  }
  if (runtime.retryDrainTimer !== null) {
    clearTimeout(runtime.retryDrainTimer);
    runtime.retryDrainTimer = null;
  }
}

function applyOptimisticOps(
  runtime: SyncSessionRuntime,
  mutationId: string,
  ops: readonly SyncOptimisticOp[],
): void {
  runtime.batchCollectionChanges(() => {
    for (const op of ops) {
      const col = runtime.collectionsByName.get(op.collection);
      if (!col) continue;
      col.applyOptimistic(mutationId, op);
    }
  });
}

function clearOptimisticEverywhere(runtime: SyncSessionRuntime, mutationId: string): void {
  runtime.batchCollectionChanges(() => {
    for (const col of runtime.collectionsByName.values()) col.clearOptimistic(mutationId);
  });
}

function applyMutationAck(
  runtime: SyncSessionRuntime,
  mutationId: string,
  changes: readonly SyncChangeRecord[],
): void {
  runtime.batchCollectionChanges(() => {
    for (const change of changes) {
      runtime.collectionsByName.get(change.collection)?.applySyncedChange(change);
    }
    runtime.clearOptimisticEverywhere(mutationId);
  });
}

export type { SyncSession };

import type { WorkspaceRole } from "../contract.ts";
import type {
  WorkspaceChangeRecord,
  WorkspaceMutateInput,
  WorkspaceMutateOutput,
  WorkspaceSyncEvent,
} from "../sync-contract.ts";
import type {
  OpenWorkspaceSyncSessionOptions,
  SyncRpcClient,
  WorkspaceSyncSession,
  WorkspaceSyncStatus,
  WorkspaceSyncStoragePort,
  WorkspaceSyncWebSocket,
} from "./workspace-sync-client-types.ts";
import type { InternalCollectionState } from "./workspace-sync-collections.ts";
import type { WorkspaceIndexedDbStore } from "./workspace-sync-idb.ts";
import type {
  WorkspaceMutationRejection,
  WorkspaceOptimisticOp,
  WorkspaceOutboxStore,
} from "./workspace-sync-outbox.ts";
import { connectLeaderSocket, scheduleReconnect } from "./workspace-sync-session-connection.ts";
import { applySyncEvent } from "./workspace-sync-session-events.ts";
import {
  createHttpRpcClient,
  enqueueStorageWrite,
  handleRevoked,
  hydrateFromStorage,
  probeAccessRevocation,
} from "./workspace-sync-session-lifecycle.ts";
import { drainOutbox, sendOverSocket } from "./workspace-sync-session-outbox.ts";
import { handleTabMessage } from "./workspace-sync-session-tabs.ts";
import type { TabSyncMessage, WorkspaceTabCoordinator } from "./workspace-tab-coordinator.ts";

// Mutable session state plus the callbacks the split session collaborators share. The session creates
// one runtime; every collaborator reads and writes it through this interface.

export interface MutationWaiter {
  readonly promise: Promise<WorkspaceMutateOutput>;
  readonly resolve: (ack: WorkspaceMutateOutput) => void;
  readonly reject: (error: Error) => void;
}

export interface SyncSessionRuntime {
  readonly options: OpenWorkspaceSyncSessionOptions;
  readonly workspaceId: string;
  readonly serviceOrigin: string;
  readonly getToken: () => string | Promise<string>;
  readonly autoReconnect: boolean;
  readonly reconnectBaseDelayMs: number;
  readonly reconnectMaxDelayMs: number;
  readonly channelName: string;

  readonly collectionsByName: Map<string, InternalCollectionState>;
  readonly storage: WorkspaceSyncStoragePort | null;
  readonly outboxStore: WorkspaceOutboxStore;
  idbStore: WorkspaceIndexedDbStore | null;

  status: WorkspaceSyncStatus;
  seq: number;
  needsCollectionSnapshot: boolean;
  workspaceKey: string;
  role: WorkspaceRole | null;
  pendingCount: number;
  leader: boolean;
  activeSocket: WorkspaceSyncWebSocket | null;
  activeRpcClient: SyncRpcClient | null;
  closed: boolean;
  revoked: boolean;
  reconnectAttempt: number;
  reconnectTimer: ReturnType<typeof setTimeout> | null;
  retryDrainTimer: ReturnType<typeof setTimeout> | null;
  connecting: boolean;
  draining: boolean;
  drainRequested: boolean;

  snapshotBuffer: Map<string, Record<string, unknown>[]> | null;
  snapshotSeenIds: Map<string, Set<string>> | null;
  snapshotSeq: number;
  snapshotKey: string;
  snapshotTotal: number;
  snapshotLoaded: number;

  storageQueue: Promise<void>;
  readonly sessionListeners: Set<() => void>;
  pendingCollectionNotifications: Set<() => void> | null;
  readonly rejectionListeners: Set<(rejection: WorkspaceMutationRejection) => void>;
  readonly mutationWaiters: Map<string, MutationWaiter>;
  readonly idleWaiters: Set<() => void>;
  tabCoordinator: WorkspaceTabCoordinator | null;
  readonly localReady: Promise<void>;
  readonly ready: Promise<void>;

  resolveLocalReady(): void;
  resolveReady(): void;
  rejectReady(error: unknown): void;

  notifyCollection(notify: () => void): void;
  batchCollectionChanges(apply: () => void): void;
  notifySession(): void;
  setStatus(next: WorkspaceSyncStatus): void;
  setPendingCount(next: number): void;
  checkIdleWaiters(): void;
  emitRejection(rejection: WorkspaceMutationRejection): void;
  notifyMutationAcknowledged(type: string, ack: WorkspaceMutateOutput): void;
  clearTimers(): void;
  applyOptimisticOps(mutationId: string, ops: readonly WorkspaceOptimisticOp[]): void;
  clearOptimisticEverywhere(mutationId: string): void;
  applyMutationAck(mutationId: string, changes: readonly WorkspaceChangeRecord[]): void;
  enqueueStorageWrite(task: () => Promise<void>): Promise<void>;
  hydrateFromStorage(): Promise<void>;
  handleRevoked(reason: string, fromPeerTab?: boolean): Promise<void>;
  createHttpRpcClient(): SyncRpcClient;
  probeAccessRevocation(): Promise<boolean>;
  scheduleReconnect(): void;
  sendOverSocket(input: WorkspaceMutateInput): Promise<WorkspaceMutateOutput>;
  drainOutbox(): Promise<void>;
  connectLeaderSocket(): Promise<void>;
  handleTabMessage(message: TabSyncMessage): void;
  applyEvent(event: WorkspaceSyncEvent): void;
}

export interface WorkspaceSyncRuntimeInit {
  readonly options: OpenWorkspaceSyncSessionOptions;
  readonly workspaceId: string;
  readonly serviceOrigin: string;
  readonly getToken: () => string | Promise<string>;
  readonly autoReconnect: boolean;
  readonly reconnectBaseDelayMs: number;
  readonly reconnectMaxDelayMs: number;
  readonly channelName: string;
  readonly collectionsByName: Map<string, InternalCollectionState>;
  readonly storage: SyncSessionRuntime["storage"];
  readonly outboxStore: WorkspaceOutboxStore;
  readonly idbStore: WorkspaceIndexedDbStore | null;
  readonly localReady: Promise<void>;
  readonly ready: Promise<void>;
  readonly resolveLocalReady: () => void;
  readonly resolveReady: () => void;
  readonly rejectReady: (error: unknown) => void;
}

export function createSyncRuntime(init: WorkspaceSyncRuntimeInit): SyncSessionRuntime {
  const runtime: SyncSessionRuntime = {
    ...init,
    status: "connecting",
    seq: 0,
    needsCollectionSnapshot: false,
    workspaceKey: "",
    role: null,
    pendingCount: 0,
    leader: true,
    activeSocket: null,
    activeRpcClient: null,
    closed: false,
    revoked: false,
    reconnectAttempt: 0,
    reconnectTimer: null,
    retryDrainTimer: null,
    connecting: false,
    draining: false,
    drainRequested: false,
    snapshotBuffer: null,
    snapshotSeenIds: null,
    snapshotSeq: 0,
    snapshotKey: "",
    snapshotTotal: 0,
    snapshotLoaded: 0,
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
    hydrateFromStorage() {
      return hydrateFromStorage(runtime);
    },
    handleRevoked(reason, fromPeerTab) {
      return handleRevoked(runtime, reason, fromPeerTab);
    },
    createHttpRpcClient() {
      return createHttpRpcClient(runtime);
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

function setStatus(runtime: SyncSessionRuntime, next: WorkspaceSyncStatus): void {
  if (runtime.status === next) return;
  if (runtime.revoked && next !== "revoked" && next !== "closed") return;
  runtime.status = next;
  runtime.options.onStatusChange?.(next);
  runtime.notifySession();
  if (runtime.leader && runtime.tabCoordinator && next !== "closed" && next !== "revoked") {
    runtime.tabCoordinator.broadcast({
      type: "leader_state",
      senderId: runtime.tabCoordinator.tabId,
      status: next,
      seq: runtime.seq,
      workspaceKey: runtime.workspaceKey,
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

function emitRejection(runtime: SyncSessionRuntime, rejection: WorkspaceMutationRejection): void {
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
  ops: readonly WorkspaceOptimisticOp[],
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
  changes: readonly WorkspaceChangeRecord[],
): void {
  runtime.batchCollectionChanges(() => {
    for (const change of changes) {
      runtime.collectionsByName.get(change.collection)?.applySyncedChange(change);
    }
    runtime.clearOptimisticEverywhere(mutationId);
  });
}

export type { WorkspaceSyncSession };
export type WorkspaceSyncSessionRuntime = SyncSessionRuntime;

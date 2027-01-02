import type {
  SyncPartition as WorkspaceSyncPartition,
  SyncPartitionedCollectionDescriptor as WorkspaceSyncPartitionedCollectionDescriptor,
  SyncStoredRows as WorkspaceSyncStoredRows,
  SyncCollection as WorkspaceSyncCollection,
  SyncCollectionDescriptor,
  SyncCollectionEntry,
} from "@sigo/sync-client";
import type {
  SyncBroadcastChannelFactory as WorkspaceSyncBroadcastChannelFactory,
  SyncProgress,
  SyncProtocolError,
  SyncStatus,
  SyncStoragePort,
} from "@sigo/sync-client";

import type { WorkspaceRole, WorkspaceRecoveryStatus } from "../contract.ts";
import type { ProjectOutcome } from "../project-outcome-contract.ts";
import type {
  WorkspaceChangeRecord,
  WorkspaceMutateInput,
  WorkspaceMutateOutput,
  WorkspaceQueryInput,
} from "../sync-contract.ts";
import type { WorkspaceSyncIdbFactory, WorkspaceSyncPersistedState } from "./workspace-sync-idb.ts";
import type {
  WorkspaceClientMutateInput,
  WorkspaceMutationRejection,
  WorkspaceOptimisticOp,
} from "./workspace-sync-outbox.ts";

export type {
  SyncPartition as WorkspaceSyncPartition,
  SyncPartitionedCollectionDescriptor as WorkspaceSyncPartitionedCollectionDescriptor,
  SyncStoredRows as WorkspaceSyncStoredRows,
  SyncCollection as WorkspaceSyncCollection,
} from "@sigo/sync-client";

type OutcomeIdentity = Pick<ProjectOutcome, "projectId" | "id">;

export interface WorkspaceSyncCollectionEntry extends SyncCollectionEntry {
  readonly onClearOutcomeReferences?: (
    session: Pick<WorkspaceSyncSession, "getCollection">,
    outcome: OutcomeIdentity,
  ) => readonly WorkspaceOptimisticOp[];
}

export type WorkspaceSyncCollectionDescriptor<T extends Record<string, unknown>> =
  SyncCollectionDescriptor<T> & WorkspaceSyncCollectionEntry;

// Public types for the headless Workspace sync client (ADR-0059, SIGO-649, SIGO-650).

export type WorkspaceSyncStatus = SyncStatus;

export type WorkspaceSyncWebSocket = Pick<
  WebSocket,
  "addEventListener" | "removeEventListener" | "send" | "readyState" | "close"
>;

export type WorkspaceSyncConnectWebSocket = (
  url: string,
  protocols: readonly string[],
  headers?: Readonly<Record<string, string>>,
) => Promise<WorkspaceSyncWebSocket>;

export type WorkspaceSyncProgress = SyncProgress;

/** Storage port for persisting the local replica and `seq` cursor (implemented by IndexedDB store by default). */
export interface WorkspaceSyncStoragePort extends Pick<SyncStoragePort, "partitions"> {
  loadInitialState(): Promise<WorkspaceSyncPersistedState | null>;
  saveSnapshot(input: {
    readonly seq: number;
    readonly workspaceKey: string;
    readonly role?: WorkspaceRole | null | undefined;
    readonly collections: Readonly<Record<string, readonly Record<string, unknown>[]>>;
  }): Promise<void>;
  saveDelta(input: {
    readonly seq: number;
    readonly change: WorkspaceChangeRecord;
    readonly partition: string | null;
  }): Promise<void>;
  clear(): Promise<void>;
}

/** Custom outbox port override (defaults to the persistent `@tanstack/offline-transactions` outbox). */
export interface WorkspaceSyncOutboxPort {
  enqueue(
    input: WorkspaceClientMutateInput,
    send: (input: WorkspaceMutateInput) => Promise<WorkspaceMutateOutput>,
  ): Promise<WorkspaceMutateOutput>;
  pendingCount(): number;
}

export interface OpenWorkspaceSyncSessionOptions {
  readonly onRecoveryStatus?: (status: WorkspaceRecoveryStatus) => void;
  readonly onRecoveryGenerationChanged?: ((generation: number) => void) | undefined;
  readonly workspaceId: string;
  readonly serviceOrigin: string;
  /** Account confirmed by the Access lifecycle before opening browser storage. */
  readonly accountId?: string | undefined;
  readonly getToken: () => string | Promise<string>;
  readonly collections: readonly WorkspaceSyncCollectionEntry[];
  /**
   * Names the partition that the first page shows, from the stored rows of the other collections. Its
   * rows are there with `localReady`.
   */
  readonly startAt?: ((stored: WorkspaceSyncStoredRows) => string | undefined) | undefined;
  readonly connectWebSocket?: WorkspaceSyncConnectWebSocket | undefined;
  readonly fetch?: typeof globalThis.fetch | undefined;
  readonly storage?: WorkspaceSyncStoragePort | undefined;
  readonly outbox?: WorkspaceSyncOutboxPort | undefined;
  /** Custom IDBFactory (e.g. `fake-indexeddb` in Node tests), `null` to disable IndexedDB, or omitted to use global `indexedDB`. */
  readonly indexedDB?: WorkspaceSyncIdbFactory | null | undefined;
  /** Explicit IndexedDB database name override (defaults to `workspaceSyncDbName`). */
  readonly dbName?: string | undefined;
  /** Custom BroadcastChannel factory for multi-tab coordination, `null` to disable, or omitted to use global `BroadcastChannel`. */
  readonly broadcastChannel?: WorkspaceSyncBroadcastChannelFactory | null | undefined;
  /** Automatic reconnect with exponential backoff when offline or disconnected (default: `true`). */
  readonly autoReconnect?: boolean | undefined;
  /** Base reconnect delay in ms (default: `500`). */
  readonly reconnectBaseDelayMs?: number | undefined;
  /** Maximum reconnect delay in ms (default: `15_000`). */
  readonly reconnectMaxDelayMs?: number | undefined;
  /** Leader lease TTL in ms for multi-tab coordination (default: `5_000`). */
  readonly leaderLeaseMs?: number | undefined;
  /** Leader heartbeat interval in ms for multi-tab coordination (default: `1_500`). */
  readonly leaderHeartbeatMs?: number | undefined;
  /** Refresh the separately queried member list after roster changes and reconnects. */
  readonly onRosterUpdated?: (() => void) | undefined;
  readonly onProgress?: ((progress: WorkspaceSyncProgress) => void) | undefined;
  readonly onStatusChange?: ((status: WorkspaceSyncStatus) => void) | undefined;
  /** Reports synced rows or events that do not match the contract this client reads (ADR-0090). */
  readonly onProtocolError?: ((error: SyncProtocolError) => void) | undefined;
  readonly onAccessRevoked?: ((reason: string) => void) | undefined;
  /** Includes acknowledgements for persisted mutations replayed after reopening. */
  readonly onMutationAcknowledged?:
    | ((type: string, ack: WorkspaceMutateOutput) => void)
    | undefined;
  readonly onMutationRejected?: ((rejection: WorkspaceMutationRejection) => void) | undefined;
  /** Mutation types whose refused input stays archived until `discardArchivedMutation`. */
  readonly archiveRejectedTypes?: ReadonlySet<string> | undefined;
  readonly onPendingCountChange?: ((count: number) => void) | undefined;
}

export interface WorkspaceSyncSession {
  readonly accountId?: string | undefined;
  getRecoveryGeneration?(): number;
  readonly workspaceId: string;
  /** Resolves once the local IndexedDB replica and persisted outbox overlays are hydrated (works offline). */
  readonly localReady: Promise<void>;
  /** Resolves once the initial snapshot or delta catch-up completes against `WorkspaceStore`. */
  readonly ready: Promise<void>;
  getStatus(): WorkspaceSyncStatus;
  getSeq(): number;
  getWorkspaceKey(): string;
  getRole(): WorkspaceRole | null;
  getPendingCount(): number;
  isLeader(): boolean;
  getCollection<T extends Record<string, unknown>>(
    descriptor: WorkspaceSyncCollectionDescriptor<T>,
  ): WorkspaceSyncCollection<T>;
  optimisticClearOutcomeReferences(outcome: OutcomeIdentity): readonly WorkspaceOptimisticOp[];
  /** The rows of one page in the collections with partitions. It is closed until `open`. */
  getPartition(partition: string): WorkspaceSyncPartition;
  /** The partition of a row, also of one that is closed. Undefined when this device has no such row. */
  findPartition<T extends Record<string, unknown>>(
    descriptor: WorkspaceSyncPartitionedCollectionDescriptor<T>,
    id: string,
  ): Promise<string | undefined>;
  mutate(input: WorkspaceClientMutateInput): Promise<WorkspaceMutateOutput>;
  mutateOverHttp(input: WorkspaceMutateInput): Promise<WorkspaceMutateOutput>;
  query(input: WorkspaceQueryInput): Promise<unknown>;
  reconnect(): void;
  waitForOutboxIdle(): Promise<void>;
  purgeLocalReplica(): Promise<void>;
  /** Refused and outdated changes that were kept, in the order in which they were made. */
  listArchivedMutations?(): Promise<readonly WorkspaceMutationRejection[]>;
  /** Forgets a kept change once its content is somewhere else. */
  discardArchivedMutation?(mutationId: string): Promise<void>;
  onMutationRejected(listener: (rejection: WorkspaceMutationRejection) => void): () => void;
  subscribe(listener: () => void): () => void;
  close(): void;
}

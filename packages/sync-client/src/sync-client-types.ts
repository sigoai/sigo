import type {
  SyncMutateInput,
  SyncMutateOutput,
  SyncQueryInput,
  SyncEvent,
  SyncQueryOutput,
  SyncRole,
} from "./protocol.ts";
import type {
  SyncCollection,
  SyncCollectionDescriptor,
  SyncCollectionEntry,
  SyncPartitionedCollectionDescriptor,
} from "./sync-collections.ts";
import type {
  SyncDeltaInput,
  SyncIdbFactory,
  SyncPersistedState,
  SyncReplicaOptions,
} from "./sync-idb.ts";
import type { SyncClientMutateInput, SyncMutationRejection } from "./sync-outbox.ts";
import type { SyncPartitionStorage } from "./sync-partition-storage.ts";
import type { SyncProtocolError } from "./sync-row-error.ts";
import type { SyncScope } from "./sync-scope.ts";
import type { SyncPartition } from "./sync-session-partition.ts";
import type { SyncUpgradeRequiredError } from "./sync-upgrade.ts";
import type { SyncBroadcastChannelFactory } from "./tab-coordinator.ts";

export type {
  SyncCollection,
  SyncCollectionDescriptor,
  SyncCollectionEntry,
} from "./sync-collections.ts";

// Public types for the headless Sync client (ADR-0059, SIGO-649, SIGO-650).

/**
 * `error`: synced data did not match the contract this client reads. The last valid rows stay
 * readable and new changes wait in the outbox until a later sync succeeds.
 * `upgrade-required`: the Service only syncs another contract version. The replica and queued
 * changes stay on this device, new changes are refused, and only an updated client syncs again.
 * `service-behind`: the Service still syncs an older contract version than this client. New changes
 * wait in the outbox, and sync goes on by itself once the Service is updated.
 */
export type SyncStatus =
  | "connecting"
  | "synced"
  | "disconnected"
  | "error"
  | "upgrade-required"
  | "service-behind"
  | "revoked"
  | "closed";

export type SyncWebSocket = Pick<
  WebSocket,
  "addEventListener" | "removeEventListener" | "send" | "readyState" | "close"
>;

export type SyncConnectWebSocket = (
  url: string,
  protocols: readonly string[],
  headers?: Readonly<Record<string, string>>,
) => Promise<SyncWebSocket>;

/** Rows as they are stored, before they are checked, by collection. */
export type SyncStoredRows = SyncPersistedState["collections"];

/** How much of what a first view needs has arrived. Deferred collections are not part of it. */
export interface SyncProgress {
  readonly loaded: number;
  readonly total: number;
}

/** Storage port for persisting the local replica and `seq` cursor (implemented by IndexedDB store by default). */
export interface SyncStoragePort {
  /**
   * Keeps the collections with partitions. Without it a session keeps their rows in memory, and loads
   * them from the Service.
   */
  readonly partitions?: SyncPartitionStorage | undefined;
  loadInitialState(): Promise<SyncPersistedState | null>;
  /** Replaces the replica. Collections with partitions are missing from it until they are finished. */
  saveSnapshot(input: {
    readonly seq: number;
    readonly scopeKey: string;
    readonly role?: SyncRole | null | undefined;
    readonly collections: Readonly<Record<string, readonly Record<string, unknown>[]>>;
  }): Promise<void>;
  saveDelta(input: SyncDeltaInput): Promise<void>;
  /**
   * Takes rows that later changes replaced out of the stored snapshot, so that no deleted or earlier
   * text stays on the device. Changes that arrive together share one call.
   */
  removeSuperseded?(): Promise<void>;
  clear(): Promise<void>;
}

/** Custom outbox port override (defaults to the persistent `@tanstack/offline-transactions` outbox). */
export interface SyncOutboxPort {
  enqueue(
    input: SyncClientMutateInput,
    send: (input: SyncMutateInput) => Promise<SyncMutateOutput>,
  ): Promise<SyncMutateOutput>;
  pendingCount(): number;
}

export interface OpenSyncSessionOptions {
  readonly scope: SyncScope;
  readonly transport: SyncTransport;
  /** The refusal of a queued change that another contract version wrote. `data` names it for code. */
  readonly outdatedMutation?: Pick<SyncMutationRejection, "code" | "reason" | "data"> | undefined;
  readonly permanentRejectionCodes?: ReadonlySet<string> | undefined;
  /**
   * Mutation types whose refused input must not be lost. The outbox archives it in the same write that
   * takes it out of the queue, until `discardArchivedMutation` says that it is safe elsewhere.
   */
  readonly archiveRejectedTypes?: ReadonlySet<string> | undefined;
  readonly collections: readonly SyncCollectionEntry[];
  /**
   * Names the partition that the first page shows, from the stored rows of the other collections. Its
   * rows are there with `localReady`.
   */
  readonly startAt?: ((stored: SyncStoredRows) => string | undefined) | undefined;
  readonly storage?: SyncStoragePort | undefined;
  readonly outbox?: SyncOutboxPort | undefined;
  /** Custom IDBFactory (e.g. `fake-indexeddb` in Node tests), `null` to disable IndexedDB, or omitted to use global `indexedDB`. */
  readonly indexedDB?: SyncIdbFactory | null | undefined;
  readonly replica?: SyncReplicaOptions | undefined;
  /** Custom BroadcastChannel factory for multi-tab coordination, `null` to disable, or omitted to use global `BroadcastChannel`. */
  readonly broadcastChannel?: SyncBroadcastChannelFactory | null | undefined;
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
  readonly onProgress?: ((progress: SyncProgress) => void) | undefined;
  readonly onStatusChange?: ((status: SyncStatus) => void) | undefined;
  /**
   * Contract version this client reads. Queued changes from another version are rejected instead of
   * sent, and every reported protocol error includes it.
   */
  readonly contractVersion?: number | undefined;
  readonly onProtocolError?: ((error: SyncProtocolError) => void) | undefined;
  readonly onAccessRevoked?: ((reason: string) => void) | undefined;
  readonly onMutationAcknowledged?: ((type: string, ack: SyncMutateOutput) => void) | undefined;
  readonly onMutationRejected?: ((rejection: SyncMutationRejection) => void) | undefined;
  readonly onPendingCountChange?: ((count: number) => void) | undefined;
}

export interface SyncSession {
  readonly scopeId: string;
  /**
   * Resolves once the local IndexedDB replica and persisted outbox overlays are hydrated (works
   * offline). Rows with partitions are read when their partition is opened.
   */
  readonly localReady: Promise<void>;
  /**
   * Resolves once the first view can be drawn from the Service's data: the initial snapshot without
   * its deferred collections, or the delta catch-up. Status `synced` means that everything has arrived.
   */
  readonly ready: Promise<void>;
  getStatus(): SyncStatus;
  getSeq(): number;
  getScopeKey(): string;
  getRole(): SyncRole | null;
  getPendingCount(): number;
  isLeader(): boolean;
  getCollection<T extends Record<string, unknown>>(
    descriptor: SyncCollectionDescriptor<T>,
  ): SyncCollection<T>;
  /** The rows of one page in the collections with partitions. It is closed until `open`. */
  getPartition(partition: string): SyncPartition;
  /** The partition of a row, also of one that is closed. Undefined when this device has no such row. */
  findPartition<T extends Record<string, unknown>>(
    descriptor: SyncPartitionedCollectionDescriptor<T>,
    id: string,
  ): Promise<string | undefined>;
  mutate(input: SyncClientMutateInput): Promise<SyncMutateOutput>;
  mutateOverHttp(input: SyncMutateInput): Promise<SyncMutateOutput>;
  query(input: SyncQueryInput): Promise<unknown>;
  reconnect(): void;
  waitForOutboxIdle(): Promise<void>;
  purgeLocalReplica(): Promise<void>;
  /** Refused and outdated changes that were kept, in the order in which they were made. */
  listArchivedMutations(): Promise<readonly SyncMutationRejection[]>;
  /** Forgets a kept change once its content is somewhere else. */
  discardArchivedMutation(mutationId: string): Promise<void>;
  onMutationRejected(listener: (rejection: SyncMutationRejection) => void): () => void;
  subscribe(listener: () => void): () => void;
  close(): void;
}

export interface SyncHttpClient {
  mutate(input: SyncMutateInput): PromiseLike<SyncMutateOutput>;
  query(input: SyncQueryInput): PromiseLike<SyncQueryOutput>;
}

export interface SyncRpcClient extends SyncHttpClient {
  sync(input: { readonly sinceSeq: number }): PromiseLike<AsyncIterable<unknown>>;
}

export interface SyncTransport {
  readonly recovery?: {
    generation: number;
    resetting?: boolean;
    changed?: ((generation: number) => void) | undefined;
    authorize(): Promise<number | "revoked" | "member_paused">;
  };
  connect(
    signal: AbortSignal,
  ): Promise<{ readonly socket: SyncWebSocket; readonly client: SyncRpcClient }>;
  createHttpClient(): SyncHttpClient;
  /** Returns undefined for an event type this client does not know. Throws `SyncRowError` when a known one is malformed. */
  decodeEvent(raw: unknown): SyncEvent | undefined;
  readRevokedCloseReason?(event: Event): string | undefined;
  /** Reads the Service's refusal from the first raw socket message or from the close event. */
  readUpgradeRequired?(event: Event): SyncUpgradeRequiredError | undefined;
  probeRevocation?(sinceSeq: number): Promise<string | undefined>;
}

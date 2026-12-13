import { createORPCClient, ORPCError } from "@orpc/client";
import { RPCLink as WebSocketRPCLink } from "@orpc/client/websocket";
import type { ContractRouterClient } from "@orpc/contract";
import { createCollection, type Collection } from "@tanstack/db";
import { z } from "zod";

import type { WorkspaceRole } from "../contract.ts";
import {
  applyProjectOverlay,
  workspaceProjectSchema,
  type ProjectOverlay,
} from "../project-contract.ts";
import {
  WORKSPACE_SYNC_PROTOCOL,
  workspaceSyncEventSchema,
  workspaceSyncPath,
  type WorkspaceChangeRecord,
  type WorkspaceMutateInput,
  type WorkspaceMutateOutput,
  type WorkspaceQueryInput,
  type WorkspaceSnapshotPhase,
  type WorkspaceSyncContract,
  type WorkspaceSyncEvent,
} from "../sync-contract.ts";
import { createWorkspaceHttpClient } from "./workspace-http-client.ts";
import {
  createIndexedDbWorkspaceStorage,
  readGlobalIndexedDb,
  workspaceSyncDbName,
  type WorkspaceIndexedDbStore,
  type WorkspaceSyncIdbFactory,
  type WorkspaceSyncPersistedState,
} from "./workspace-sync-idb.ts";
import {
  classifyWorkspaceMutationRejection,
  createMemoryOutboxStorage,
  createWorkspaceOutboxStore,
  WorkspaceSyncMutationRejectedError,
  type WorkspaceClientMutateInput,
  type WorkspaceMutationRejection,
  type WorkspaceOptimisticOp,
  type WorkspaceOutboxStore,
} from "./workspace-sync-outbox.ts";
import {
  createWorkspaceTabCoordinator,
  type TabSyncMessage,
  type WorkspaceSyncBroadcastChannelFactory,
  type WorkspaceTabCoordinator,
} from "./workspace-tab-coordinator.ts";

// Headless Workspace sync client (ADR-0059, SIGO-649, SIGO-650).
// Wraps TanStack DB + IndexedDB persistence + `@tanstack/offline-transactions` outbox + multi-tab coordination
// behind a narrow collection & session interface so callers never import TanStack DB directly.

export type WorkspaceSyncStatus = "connecting" | "synced" | "disconnected" | "revoked" | "closed";

export type WorkspaceSyncWebSocket = Pick<
  WebSocket,
  "addEventListener" | "removeEventListener" | "send" | "readyState" | "close"
>;

export type WorkspaceSyncConnectWebSocket = (
  url: string,
  protocols: readonly string[],
  headers?: Readonly<Record<string, string>>,
) => Promise<WorkspaceSyncWebSocket>;

export interface WorkspaceSyncCollectionEntry {
  readonly name: string;
  readonly readKey?: ((item: Record<string, unknown>) => string | undefined) | undefined;
  readonly parseEntry: (
    raw: unknown,
  ) => { readonly id: string; readonly item: Record<string, unknown> } | undefined;
}

export interface WorkspaceSyncCollectionDescriptor<
  T extends Record<string, unknown>,
> extends WorkspaceSyncCollectionEntry {
  readonly schema: z.ZodType<T>;
  readonly getKey: (item: T) => string;
  readonly readTyped?: ((item: Record<string, unknown>) => T | undefined) | undefined;
  readonly rememberTyped?: ((item: T) => void) | undefined;
  readonly getCachedFacade?:
    | ((owner: object, create: () => WorkspaceSyncCollection<T>) => WorkspaceSyncCollection<T>)
    | undefined;
}

/** Creates a typed, runtime-validated collection descriptor for `openWorkspaceSyncSession` and `getCollection`. */
export function defineWorkspaceCollection<T extends Record<string, unknown>>(config: {
  readonly name: string;
  readonly schema: z.ZodType<T>;
  readonly getKey: (item: T) => string;
  /** Optional fast structural validator for hot 10k-row snapshot paths; falls back to `schema.safeParse`. */
  readonly fastParse?: ((raw: unknown) => T | undefined) | undefined;
}): WorkspaceSyncCollectionDescriptor<T> {
  const { fastParse } = config;
  const validatedItems = new WeakMap<Record<string, unknown>, T>();
  const facadesByOwner = new WeakMap<object, WorkspaceSyncCollection<T>>();
  return {
    name: config.name,
    schema: config.schema,
    getKey: config.getKey,
    readKey: (item) => {
      const known = validatedItems.get(item);
      return known !== undefined ? config.getKey(known) : undefined;
    },
    readTyped: (item) => validatedItems.get(item),
    rememberTyped: (item) => {
      validatedItems.set(item, item);
    },
    getCachedFacade: (owner, create) => {
      const existing = facadesByOwner.get(owner);
      if (existing) return existing;
      const next = create();
      facadesByOwner.set(owner, next);
      return next;
    },
    parseEntry: (raw: unknown) => {
      if (fastParse) {
        const fast = fastParse(raw);
        if (fast !== undefined) {
          validatedItems.set(fast, fast);
          return { id: config.getKey(fast), item: fast };
        }
      }
      const parsed = config.schema.safeParse(raw);
      if (!parsed.success) return undefined;
      validatedItems.set(parsed.data, parsed.data);
      return { id: config.getKey(parsed.data), item: parsed.data };
    },
  };
}

export interface WorkspaceSyncCollection<T extends Record<string, unknown>> {
  readonly name: string;
  get(id: string): T | undefined;
  has(id: string): boolean;
  list(): readonly T[];
  getState(): readonly T[];
  getInitialState(): readonly T[];
  readonly size: number;
  subscribe(listener: () => void): () => void;
  applyOptimisticUpsert(mutationId: string, item: T): void;
  applyOptimisticDelete(mutationId: string, id: string): void;
  clearOptimistic(mutationId: string): void;
}

export interface WorkspaceSyncProgress {
  readonly loaded: number;
  readonly total: number;
  readonly phase?: WorkspaceSnapshotPhase | undefined;
}

/** Storage port for persisting the local replica and `seq` cursor (implemented by IndexedDB store by default). */
export interface WorkspaceSyncStoragePort {
  loadInitialState(): Promise<WorkspaceSyncPersistedState | null>;
  saveSnapshot(input: {
    readonly seq: number;
    readonly workspaceKey: string;
    readonly role?: WorkspaceRole | null | undefined;
    readonly collections: Readonly<Record<string, readonly Record<string, unknown>[]>>;
  }): Promise<void>;
  saveDelta(input: { readonly seq: number; readonly change: WorkspaceChangeRecord }): Promise<void>;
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
  readonly workspaceId: string;
  readonly serviceOrigin: string;
  readonly getToken: () => string | Promise<string>;
  readonly collections: readonly WorkspaceSyncCollectionEntry[];
  readonly connectWebSocket?: WorkspaceSyncConnectWebSocket | undefined;
  readonly fetch?: typeof globalThis.fetch | undefined;
  readonly storage?: WorkspaceSyncStoragePort | undefined;
  readonly outbox?: WorkspaceSyncOutboxPort | undefined;
  /** Custom IDBFactory (e.g. `fake-indexeddb` in Node tests), `null` to disable IndexedDB, or omitted to use global `indexedDB`. */
  readonly indexedDB?: WorkspaceSyncIdbFactory | null | undefined;
  /** Explicit IndexedDB database name override (defaults to `workspaceSyncDbName(serviceOrigin, workspaceId)`). */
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
  readonly onProgress?: ((progress: WorkspaceSyncProgress) => void) | undefined;
  readonly onStatusChange?: ((status: WorkspaceSyncStatus) => void) | undefined;
  readonly onAccessRevoked?: ((reason: string) => void) | undefined;
  readonly onMutationRejected?: ((rejection: WorkspaceMutationRejection) => void) | undefined;
  readonly onPendingCountChange?: ((count: number) => void) | undefined;
}

export interface WorkspaceSyncSession {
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
  mutate(input: WorkspaceClientMutateInput): Promise<WorkspaceMutateOutput>;
  mutateOverHttp(input: WorkspaceMutateInput): Promise<WorkspaceMutateOutput>;
  query(input: WorkspaceQueryInput): Promise<unknown>;
  reconnect(): void;
  waitForOutboxIdle(): Promise<void>;
  purgeLocalReplica(): Promise<void>;
  onMutationRejected(listener: (rejection: WorkspaceMutationRejection) => void): () => void;
  subscribe(listener: () => void): () => void;
  close(): void;
}

type SyncRpcClient = ContractRouterClient<WorkspaceSyncContract>;

interface SyncWriter<T extends Record<string, unknown>> {
  begin: (options?: { snapshot?: boolean }) => void;
  write: (
    message:
      | { type: "insert"; value: T }
      | { type: "update"; value: T }
      | { type: "delete"; key: string },
  ) => void;
  commit: () => void;
  markReady: () => void;
}

type InternalOptimisticOp =
  | { readonly op: "upsert"; readonly id: string; readonly item: Record<string, unknown> }
  | { readonly op: "delete"; readonly id: string }
  | { readonly op: "project_overlay"; readonly id: string; readonly overlay: ProjectOverlay };

interface InternalCollectionState {
  readonly entry: WorkspaceSyncCollectionEntry;
  readonly tanstack: Collection<Record<string, unknown>, string>;
  readonly syncedRows: Map<string, Record<string, unknown>>;
  readonly effectiveRows: Map<string, Record<string, unknown>>;
  readonly renderedKeys: Set<string>;
  readonly optimisticOrder: string[];
  readonly optimisticByMutation: Map<string, InternalOptimisticOp[]>;
  readonly listeners: Set<() => void>;
  writer: SyncWriter<Record<string, unknown>> | null;
  getCachedList(): readonly Record<string, unknown>[];
  isReady(): boolean;
  recomputeKeys(ids: Iterable<string>): void;
  replaceAllSynced(items: readonly Record<string, unknown>[]): void;
  upsertSyncedBatch(items: readonly Record<string, unknown>[]): string[];
  pruneSyncedExcept(keepIds: ReadonlySet<string>): void;
  applySyncedChange(change: WorkspaceChangeRecord): void;
  applyOptimistic(
    mutationId: string,
    op:
      | { readonly op: "upsert"; readonly item: Record<string, unknown> }
      | { readonly op: "delete"; readonly id: string }
      | { readonly op: "project_overlay"; readonly overlay: ProjectOverlay },
  ): void;
  clearOptimistic(mutationId: string): void;
  clearAll(): void;
}

function isPlainRecord(value: unknown): value is Record<string, unknown> {
  return value !== null && typeof value === "object" && !Array.isArray(value);
}

const closeEventSchema = z.object({
  code: z.number().optional(),
  reason: z.string().optional(),
});

// Internal registry allowing `@sigo/workspaces/headless` to inspect the backing TanStack DB collection
// without ever exposing TanStack DB types outside `@sigo/workspaces`.
const internalCollectionByFacade = new WeakMap<
  object,
  Collection<Record<string, unknown>, string>
>();
const internalStateByFacade = new WeakMap<object, InternalCollectionState>();

/** @internal Used only by `contexts/workspaces/src/headless/` to bind TanStack DB readiness. */
export function getInternalTanStackCollection(
  collection: object,
): Collection<Record<string, unknown>, string> | undefined {
  return internalCollectionByFacade.get(collection);
}

/** @internal Used only by `contexts/workspaces/src/headless/` to read readiness cleanly. */
export function isWorkspaceSyncCollectionReady(collection: object): boolean {
  return internalStateByFacade.get(collection)?.isReady() ?? true;
}

function stripVirtualProps(item: Record<string, unknown>): Record<string, unknown> {
  const clean: Record<string, unknown> = {};
  for (const [key, value] of Object.entries(item)) {
    if (
      key === "$collectionId" ||
      key === "$hasPendingWrites" ||
      key === "$key" ||
      key === "$origin"
    ) {
      continue;
    }
    clean[key] = value;
  }
  return clean;
}

function createTypedFacade<T extends Record<string, unknown>>(
  state: InternalCollectionState,
  descriptor: WorkspaceSyncCollectionDescriptor<T>,
): WorkspaceSyncCollection<T> {
  const localTypedItems = new WeakMap<Record<string, unknown>, T>();
  let cachedSource: readonly Record<string, unknown>[] | null = null;
  let cachedItems: readonly T[] = [];

  const readTypedItem = (value: Record<string, unknown>): T | undefined => {
    const known = descriptor.readTyped?.(value) ?? localTypedItems.get(value);
    if (known !== undefined) return known;
    const parsed = descriptor.schema.safeParse(value);
    if (!parsed.success) return undefined;
    localTypedItems.set(value, parsed.data);
    return parsed.data;
  };

  const readValidatedList = (): readonly T[] => {
    const source = state.getCachedList();
    if (cachedSource === source) {
      return cachedItems;
    }
    const items: T[] = [];
    for (let i = 0; i < source.length; i += 1) {
      const row = source[i];
      if (!row) continue;
      const typed = readTypedItem(row);
      if (typed !== undefined) items.push(typed);
    }
    cachedSource = source;
    cachedItems = items;
    return items;
  };

  const facade: WorkspaceSyncCollection<T> = {
    name: descriptor.name,
    get: (id) => {
      const value = state.effectiveRows.get(id);
      if (!value) return undefined;
      return readTypedItem(value);
    },
    has: (id) => state.effectiveRows.has(id),
    list: readValidatedList,
    getState: readValidatedList,
    getInitialState: readValidatedList,
    get size() {
      return state.effectiveRows.size;
    },
    subscribe: (listener) => {
      state.listeners.add(listener);
      return () => {
        state.listeners.delete(listener);
      };
    },
    applyOptimisticUpsert: (mutationId, item) => {
      localTypedItems.set(item, item);
      descriptor.rememberTyped?.(item);
      state.applyOptimistic(mutationId, { op: "upsert", item });
    },
    applyOptimisticDelete: (mutationId, id) =>
      state.applyOptimistic(mutationId, { op: "delete", id }),
    clearOptimistic: (mutationId) => state.clearOptimistic(mutationId),
  };
  internalCollectionByFacade.set(facade, state.tanstack);
  internalStateByFacade.set(facade, state);
  return facade;
}

function createInternalCollection(
  workspaceId: string,
  entry: WorkspaceSyncCollectionEntry,
  notifyCollection: (notify: () => void) => void,
): InternalCollectionState {
  const syncedRows = new Map<string, Record<string, unknown>>();
  const effectiveRows = new Map<string, Record<string, unknown>>();
  const renderedKeys = new Set<string>();
  const optimisticOrder: string[] = [];
  const optimisticByMutation = new Map<string, InternalOptimisticOp[]>();
  const listeners = new Set<() => void>();

  let writer: SyncWriter<Record<string, unknown>> | null = null;
  let readyFlag = false;
  let cachedList: readonly Record<string, unknown>[] | null = null;
  let pendingBulkMirrorTimer: ReturnType<typeof setTimeout> | null = null;

  function cancelPendingBulkMirror(): void {
    if (pendingBulkMirrorTimer !== null) {
      clearTimeout(pendingBulkMirrorTimer);
      pendingBulkMirrorTimer = null;
    }
  }

  function flushTanStackSnapshot(): void {
    if (!writer) return;
    writer.begin({ snapshot: true });
    renderedKeys.clear();
    for (const [id, item] of effectiveRows) {
      writer.write({ type: "insert", value: item });
      renderedKeys.add(id);
    }
    writer.commit();
    writer.markReady();
    readyFlag = true;
  }

  function invalidateCachedList(): void {
    cachedList = null;
  }

  function getCachedList(): readonly Record<string, unknown>[] {
    if (cachedList === null) {
      cachedList = [...effectiveRows.values()];
    }
    return cachedList;
  }

  const tanstack = createCollection<Record<string, unknown>, string>({
    id: `workspace:${workspaceId}:${entry.name}`,
    getKey: (item) => {
      const knownKey = entry.readKey?.(item);
      if (knownKey !== undefined) {
        return knownKey;
      }
      const parsed = entry.parseEntry(stripVirtualProps(item));
      if (!parsed) {
        throw new Error(`Invalid row in collection "${entry.name}".`);
      }
      return parsed.id;
    },
    gcTime: 0,
    startSync: true,
    sync: {
      sync: ({ begin, write, commit, markReady }) => {
        writer = {
          begin,
          write: (message) => write(message),
          commit: () => {
            void commit();
          },
          markReady,
        };
        readyFlag = true;
        markReady();
      },
    },
  });

  function notifyListeners(): void {
    for (const listener of listeners) listener();
  }

  function notify(): void {
    notifyCollection(notifyListeners);
  }

  function computeEffective(id: string): Record<string, unknown> | undefined {
    let current = syncedRows.get(id);
    if (optimisticOrder.length === 0) return current;
    for (const mutationId of optimisticOrder) {
      const ops = optimisticByMutation.get(mutationId);
      if (!ops) continue;
      for (const op of ops) {
        if (op.id !== id) continue;
        switch (op.op) {
          case "upsert":
            current = op.item;
            break;
          case "delete":
            current = undefined;
            break;
          case "project_overlay": {
            if (!current) break;
            const project = workspaceProjectSchema.parse(current);
            current = applyProjectOverlay(project, op.overlay);
            break;
          }
        }
      }
    }
    return current;
  }

  function recomputeKeys(ids: Iterable<string>): void {
    const uniqueIds = [...new Set(ids)];
    if (uniqueIds.length === 0) return;

    const mirrorDeferred = pendingBulkMirrorTimer !== null;
    if (writer && !mirrorDeferred) writer.begin();
    for (const id of uniqueIds) {
      const next = computeEffective(id);
      const existed = renderedKeys.has(id);
      if (next !== undefined) {
        effectiveRows.set(id, next);
        if (writer && !mirrorDeferred) {
          writer.write({ type: existed ? "update" : "insert", value: next });
        }
        renderedKeys.add(id);
      } else {
        effectiveRows.delete(id);
        if (existed) {
          if (writer && !mirrorDeferred) writer.write({ type: "delete", key: id });
          renderedKeys.delete(id);
        }
      }
    }
    if (writer && !mirrorDeferred) writer.commit();
    invalidateCachedList();
    notify();
  }

  function replaceAllSynced(items: readonly Record<string, unknown>[]): void {
    cancelPendingBulkMirror();
    syncedRows.clear();
    for (let i = 0; i < items.length; i += 1) {
      const raw = items[i];
      const parsed = entry.parseEntry(raw);
      if (!parsed) continue;
      syncedRows.set(parsed.id, parsed.item);
    }

    effectiveRows.clear();
    const hasOptimistic = optimisticOrder.length > 0;
    if (!hasOptimistic) {
      for (const [id, item] of syncedRows) {
        effectiveRows.set(id, item);
      }
    } else {
      const allKeys = new Set<string>(syncedRows.keys());
      for (const mutationId of optimisticOrder) {
        for (const op of optimisticByMutation.get(mutationId) ?? []) {
          allKeys.add(op.id);
        }
      }
      for (const id of allKeys) {
        const next = computeEffective(id);
        if (next !== undefined) effectiveRows.set(id, next);
      }
    }

    // For large snapshots (> 500 rows), notify React subscribers immediately so cached first paint
    // stays well under 100 ms, then mirror into TanStack DB on the next macrotask.
    if (writer && effectiveRows.size > 500) {
      renderedKeys.clear();
      for (const id of effectiveRows.keys()) {
        renderedKeys.add(id);
      }
      readyFlag = true;
      invalidateCachedList();
      notify();
      pendingBulkMirrorTimer = setTimeout(() => {
        pendingBulkMirrorTimer = null;
        flushTanStackSnapshot();
      }, 0);
      return;
    }

    if (writer) {
      flushTanStackSnapshot();
    } else {
      renderedKeys.clear();
      for (const id of effectiveRows.keys()) {
        renderedKeys.add(id);
      }
    }
    invalidateCachedList();
    notify();
  }

  function upsertSyncedBatch(items: readonly Record<string, unknown>[]): string[] {
    const touchedIds: string[] = [];
    for (let i = 0; i < items.length; i += 1) {
      const parsed = entry.parseEntry(items[i]);
      if (!parsed) continue;
      syncedRows.set(parsed.id, parsed.item);
      touchedIds.push(parsed.id);
    }
    if (touchedIds.length > 0) {
      recomputeKeys(touchedIds);
    }
    return touchedIds;
  }

  function pruneSyncedExcept(keepIds: ReadonlySet<string>): void {
    const removed: string[] = [];
    for (const id of syncedRows.keys()) {
      if (!keepIds.has(id)) {
        removed.push(id);
      }
    }
    for (const id of removed) {
      syncedRows.delete(id);
    }
    if (removed.length > 0) {
      recomputeKeys(removed);
    }
  }

  function applySyncedChange(change: WorkspaceChangeRecord): void {
    if (change.op === "delete") {
      syncedRows.delete(change.entityId);
      recomputeKeys([change.entityId]);
      return;
    }
    const parsed = entry.parseEntry(change.payload);
    if (!parsed) return;
    syncedRows.set(parsed.id, parsed.item);
    recomputeKeys([parsed.id]);
  }

  function applyOptimistic(
    mutationId: string,
    op:
      | { readonly op: "upsert"; readonly item: Record<string, unknown> }
      | { readonly op: "delete"; readonly id: string }
      | { readonly op: "project_overlay"; readonly overlay: ProjectOverlay },
  ): void {
    let ops = optimisticByMutation.get(mutationId);
    if (!ops) {
      ops = [];
      optimisticByMutation.set(mutationId, ops);
      optimisticOrder.push(mutationId);
    }
    if (op.op === "upsert") {
      const parsed = entry.parseEntry(op.item);
      if (!parsed) {
        throw new Error(`Invalid optimistic item for collection "${entry.name}".`);
      }
      ops.push({ op: "upsert", id: parsed.id, item: parsed.item });
      recomputeKeys([parsed.id]);
    } else if (op.op === "delete") {
      ops.push({ op: "delete", id: op.id });
      recomputeKeys([op.id]);
    } else {
      ops.push({ ...op, id: op.overlay.id });
      recomputeKeys([op.overlay.id]);
    }
  }

  function clearOptimistic(mutationId: string): void {
    const ops = optimisticByMutation.get(mutationId);
    if (!ops) return;
    const affectedIds = ops.map((op) => op.id);
    optimisticByMutation.delete(mutationId);
    const index = optimisticOrder.indexOf(mutationId);
    if (index >= 0) optimisticOrder.splice(index, 1);
    recomputeKeys(affectedIds);
  }

  function clearAll(): void {
    cancelPendingBulkMirror();
    syncedRows.clear();
    effectiveRows.clear();
    optimisticByMutation.clear();
    optimisticOrder.length = 0;
    if (writer) {
      writer.begin({ snapshot: true });
      renderedKeys.clear();
      writer.commit();
    } else {
      renderedKeys.clear();
    }
    invalidateCachedList();
    notify();
  }

  return {
    entry,
    tanstack,
    syncedRows,
    effectiveRows,
    renderedKeys,
    optimisticOrder,
    optimisticByMutation,
    listeners,
    get writer() {
      return writer;
    },
    set writer(next) {
      writer = next;
    },
    getCachedList,
    isReady: () => readyFlag,
    recomputeKeys,
    replaceAllSynced,
    upsertSyncedBatch,
    pruneSyncedExcept,
    applySyncedChange,
    applyOptimistic,
    clearOptimistic,
    clearAll,
  };
}

function defaultConnectWebSocket(
  url: string,
  protocols: readonly string[],
): Promise<WorkspaceSyncWebSocket> {
  return new Promise((resolve, reject) => {
    const socket = new WebSocket(url, [...protocols]);
    const onOpen = () => {
      socket.removeEventListener("error", onError);
      resolve(socket);
    };
    const onError = () => {
      socket.removeEventListener("open", onOpen);
      reject(new Error(`Failed to open Workspace sync WebSocket: ${url}`));
    };
    socket.addEventListener("open", onOpen, { once: true });
    socket.addEventListener("error", onError, { once: true });
  });
}

const SAFE_WS_SUBPROTOCOL_TOKEN = /^[A-Za-z0-9._-]+$/;
const B64U_TOKEN_PREFIX = "b64u.";

function encodeWebSocketSubprotocolToken(token: string): string {
  if (SAFE_WS_SUBPROTOCOL_TOKEN.test(token) && !token.startsWith(B64U_TOKEN_PREFIX)) {
    return token;
  }
  const bytes = new TextEncoder().encode(token);
  let binary = "";
  for (let i = 0; i < bytes.length; i += 1) {
    binary += String.fromCharCode(bytes[i]!);
  }
  const base64url = btoa(binary).replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/g, "");
  return `${B64U_TOKEN_PREFIX}${base64url}`;
}

function toWebSocketUrl(serviceOrigin: string, path: string): string {
  const url = new URL(path, serviceOrigin);
  url.protocol = url.protocol === "https:" ? "wss:" : "ws:";
  return url.href;
}

const REVOKED_CLOSE_CODES = new Set([4403, 4404]);
const DEFAULT_RECONNECT_BASE_MS = 500;
const DEFAULT_RECONNECT_MAX_MS = 15_000;

interface MutationWaiter {
  readonly resolve: (ack: WorkspaceMutateOutput) => void;
  readonly reject: (error: Error) => void;
}

function isBrowserOffline(): boolean {
  const nav = (globalThis as { readonly navigator?: { readonly onLine?: unknown } }).navigator;
  return nav?.onLine === false;
}

/**
 * Opens a local-first Workspace sync session backed by TanStack DB, IndexedDB persistence,
 * a `@tanstack/offline-transactions` outbox, and multi-tab leader coordination.
 */
export function openWorkspaceSyncSession(
  options: OpenWorkspaceSyncSessionOptions,
): WorkspaceSyncSession {
  const { workspaceId, serviceOrigin, getToken } = options;
  const connectWebSocket = options.connectWebSocket ?? defaultConnectWebSocket;
  const autoReconnect = options.autoReconnect ?? true;
  const reconnectBaseDelayMs = options.reconnectBaseDelayMs ?? DEFAULT_RECONNECT_BASE_MS;
  const reconnectMaxDelayMs = options.reconnectMaxDelayMs ?? DEFAULT_RECONNECT_MAX_MS;

  let pendingCollectionNotifications: Set<() => void> | null = null;
  function notifyCollection(notify: () => void): void {
    if (pendingCollectionNotifications) pendingCollectionNotifications.add(notify);
    else notify();
  }

  function batchCollectionChanges(apply: () => void): void {
    if (pendingCollectionNotifications) {
      apply();
      return;
    }
    const notifications = new Set<() => void>();
    pendingCollectionNotifications = notifications;
    try {
      apply();
    } finally {
      pendingCollectionNotifications = null;
      for (const notify of notifications) notify();
    }
  }

  const collectionsByName = new Map<string, InternalCollectionState>();
  for (const entry of options.collections) {
    collectionsByName.set(
      entry.name,
      createInternalCollection(workspaceId, entry, notifyCollection),
    );
  }

  // Resolve IndexedDB storage unless explicitly disabled (`indexedDB: null`) or custom `storage` injected.
  let idbStore: WorkspaceIndexedDbStore | null = null;
  if (!options.storage && options.indexedDB !== null) {
    const factory = options.indexedDB ?? readGlobalIndexedDb();
    if (factory) {
      idbStore = createIndexedDbWorkspaceStorage({
        workspaceId,
        serviceOrigin,
        ...(options.dbName !== undefined && { dbName: options.dbName }),
        indexedDB: factory,
      });
    }
  }
  const storage: WorkspaceSyncStoragePort | null = options.storage ?? idbStore;
  const outboxStore: WorkspaceOutboxStore = createWorkspaceOutboxStore(
    idbStore ? idbStore.outboxStorage : createMemoryOutboxStorage(),
  );

  let status: WorkspaceSyncStatus = "connecting";
  let seq = 0;
  let needsCollectionSnapshot = false;
  let workspaceKey = "";
  let role: WorkspaceRole | null = null;
  let pendingCount = 0;
  let leader = true;
  let activeSocket: WorkspaceSyncWebSocket | null = null;
  let activeRpcClient: SyncRpcClient | null = null;
  let closed = false;
  let revoked = false;
  let reconnectAttempt = 0;
  let reconnectTimer: ReturnType<typeof setTimeout> | null = null;
  let retryDrainTimer: ReturnType<typeof setTimeout> | null = null;
  let connecting = false;
  let draining = false;
  let drainRequested = false;

  // Snapshot assembly state while streaming snapshot_start -> snapshot_chunk* -> snapshot_end.
  let snapshotBuffer: Map<string, Record<string, unknown>[]> | null = null;
  let snapshotSeenIds: Map<string, Set<string>> | null = null;
  let snapshotSeq = 0;
  let snapshotKey = "";
  let snapshotTotal = 0;
  let snapshotLoaded = 0;

  // Serialized storage write queue so IndexedDB updates finish in order before `waitForOutboxIdle` / `close`.
  let storageQueue: Promise<void> = Promise.resolve();
  function enqueueStorageWrite(task: () => Promise<void>): Promise<void> {
    const next = storageQueue.then(async () => {
      if (revoked) return;
      try {
        await task();
      } catch {
        // Non-fatal: storage errors on closing/purged DB must not break the sync loop.
      }
    });
    storageQueue = next;
    return next;
  }

  const sessionListeners = new Set<() => void>();
  const rejectionListeners = new Set<(rejection: WorkspaceMutationRejection) => void>();
  if (options.onMutationRejected) {
    rejectionListeners.add(options.onMutationRejected);
  }
  const mutationWaiters = new Map<string, MutationWaiter>();
  const idleWaiters = new Set<() => void>();

  let tabCoordinator: WorkspaceTabCoordinator | null = null;
  const channelName = options.dbName ?? workspaceSyncDbName(serviceOrigin, workspaceId);

  function notifySession(): void {
    for (const listener of sessionListeners) listener();
  }

  function setStatus(next: WorkspaceSyncStatus): void {
    if (status === next) return;
    if (revoked && next !== "revoked" && next !== "closed") return;
    status = next;
    options.onStatusChange?.(next);
    notifySession();
    if (leader && tabCoordinator && next !== "closed" && next !== "revoked") {
      tabCoordinator.broadcast({
        type: "leader_state",
        senderId: tabCoordinator.tabId,
        status: next,
        seq,
        workspaceKey,
        role,
        pendingCount,
      });
    }
  }

  function setPendingCount(next: number): void {
    const normalized = Math.max(0, next);
    if (pendingCount === normalized) {
      if (normalized === 0) checkIdleWaiters();
      return;
    }
    pendingCount = normalized;
    options.onPendingCountChange?.(normalized);
    notifySession();
    if (normalized === 0) checkIdleWaiters();
  }

  function checkIdleWaiters(): void {
    if (pendingCount > 0 || draining) return;
    if (idleWaiters.size === 0) return;
    const waiting = [...idleWaiters];
    idleWaiters.clear();
    void storageQueue.then(() => {
      for (const resolve of waiting) resolve();
    });
  }

  function emitRejection(rejection: WorkspaceMutationRejection): void {
    for (const listener of rejectionListeners) {
      listener(rejection);
    }
  }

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

  function clearTimers(): void {
    if (reconnectTimer !== null) {
      clearTimeout(reconnectTimer);
      reconnectTimer = null;
    }
    if (retryDrainTimer !== null) {
      clearTimeout(retryDrainTimer);
      retryDrainTimer = null;
    }
  }

  function applyOptimisticOps(mutationId: string, ops: readonly WorkspaceOptimisticOp[]): void {
    batchCollectionChanges(() => {
      for (const op of ops) {
        const col = collectionsByName.get(op.collection);
        if (!col) continue;
        col.applyOptimistic(mutationId, op);
      }
    });
  }

  function clearOptimisticEverywhere(mutationId: string): void {
    batchCollectionChanges(() => {
      for (const col of collectionsByName.values()) col.clearOptimistic(mutationId);
    });
  }

  function applyMutationAck(mutationId: string, changes: readonly WorkspaceChangeRecord[]): void {
    batchCollectionChanges(() => {
      for (const change of changes) {
        collectionsByName.get(change.collection)?.applySyncedChange(change);
      }
      clearOptimisticEverywhere(mutationId);
    });
  }

  async function hydrateFromStorage(): Promise<void> {
    if (storage) {
      try {
        const cached = await storage.loadInitialState();
        if (cached && !closed && !revoked) {
          seq = cached.seq;
          const cachedNames = new Set(
            cached.snapshotCollections ?? Object.keys(cached.collections),
          );
          needsCollectionSnapshot = options.collections.some(({ name }) => !cachedNames.has(name));
          workspaceKey = cached.workspaceKey;
          if (cached.role !== undefined) role = cached.role;
          for (const [name, col] of collectionsByName) {
            const items = cached.collections[name];
            if (items) col.replaceAllSynced(items);
          }
        }
      } catch {
        // Non-fatal: corrupted or unavailable IndexedDB falls back to server snapshot.
      }
    }
    if (!options.outbox && !closed && !revoked) {
      try {
        const pendingEntries = await outboxStore.list();
        for (const entry of pendingEntries) {
          applyOptimisticOps(entry.mutationId, entry.optimistic);
        }
        setPendingCount(pendingEntries.length);
      } catch {
        // Non-fatal: outbox restore errors will recover on next sync.
      }
    }
    notifySession();
    resolveLocalReady();
  }

  async function handleRevoked(reason: string, fromPeerTab = false): Promise<void> {
    if (revoked || closed) return;
    revoked = true;
    clearTimers();
    if (activeSocket) {
      try {
        activeSocket.close(1000, "revoked");
      } catch {
        // Ignore close errors on already-closing socket.
      }
      activeSocket = null;
      activeRpcClient = null;
    }

    for (const col of collectionsByName.values()) col.clearAll();
    setPendingCount(0);

    const revokeError = new Error(reason || "access_revoked");
    for (const [, waiter] of mutationWaiters) {
      waiter.reject(revokeError);
    }
    mutationWaiters.clear();

    if (!fromPeerTab) {
      tabCoordinator?.broadcast({
        type: "access_revoked",
        senderId: tabCoordinator.tabId,
        reason: reason || "access_revoked",
      });
      await tabCoordinator?.dispose();
      tabCoordinator = null;
      // Wait for any in-flight storage write before wiping so it cannot re-open IndexedDB after delete.
      await storageQueue.catch(() => undefined);
      await outboxStore.clear().catch(() => undefined);
      if (storage) {
        await storage.clear().catch(() => undefined);
      }
    } else {
      await tabCoordinator?.dispose();
      tabCoordinator = null;
      idbStore?.close();
    }

    setStatus("revoked");
    options.onAccessRevoked?.(reason || "access_revoked");
    rejectReady(revokeError);
  }

  function createHttpRpcClient(): SyncRpcClient {
    return createWorkspaceHttpClient({
      serviceOrigin,
      workspaceId,
      getToken,
      fetch: options.fetch,
    });
  }

  /**
   * Probes the HTTP sync endpoint after a failed WebSocket upgrade to distinguish
   * "offline / transient transport failure" from "HTTP 404 member removed / Workspace deleted".
   */
  async function probeAccessRevocation(): Promise<boolean> {
    if (closed || revoked) return false;
    if (!options.fetch && typeof globalThis.fetch === "undefined") return false;
    try {
      const httpClient = createHttpRpcClient();
      await httpClient.pull({ sinceSeq: seq });
      return false;
    } catch (error) {
      if (error instanceof ORPCError && error.code === "NOT_FOUND") {
        await handleRevoked("member_removed");
        return true;
      }
      return false;
    }
  }

  function applyEvent(event: WorkspaceSyncEvent): void {
    switch (event.type) {
      case "snapshot_start": {
        snapshotBuffer = new Map();
        snapshotSeenIds = new Map();
        for (const name of collectionsByName.keys()) {
          snapshotBuffer.set(name, []);
          snapshotSeenIds.set(name, new Set());
        }
        snapshotSeq = event.seq;
        snapshotKey = event.workspaceKey;
        snapshotTotal = event.totalCount;
        snapshotLoaded = 0;
        workspaceKey = event.workspaceKey;
        options.onProgress?.({ loaded: 0, total: snapshotTotal });
        return;
      }
      case "snapshot_chunk": {
        if (!snapshotBuffer || !snapshotSeenIds) return;
        let list = snapshotBuffer.get(event.collection);
        if (!list) {
          list = [];
          snapshotBuffer.set(event.collection, list);
        }
        let seen = snapshotSeenIds.get(event.collection);
        if (!seen) {
          seen = new Set();
          snapshotSeenIds.set(event.collection, seen);
        }
        const chunkRecords: Record<string, unknown>[] = [];
        for (let i = 0; i < event.items.length; i += 1) {
          const item = event.items[i];
          if (isPlainRecord(item)) {
            list.push(item);
            chunkRecords.push(item);
          }
        }
        // Apply streamed chunks incrementally so open entities appear before closed entities finish!
        const col = collectionsByName.get(event.collection);
        if (col && chunkRecords.length > 0) {
          const ids = col.upsertSyncedBatch(chunkRecords);
          for (const id of ids) seen.add(id);
        }
        snapshotLoaded += event.items.length;
        options.onProgress?.({
          loaded: snapshotLoaded,
          total: snapshotTotal,
          ...(event.phase !== undefined && { phase: event.phase }),
        });
        return;
      }
      case "snapshot_end": {
        if (!snapshotBuffer || !snapshotSeenIds) return;
        const persisted: Record<string, readonly Record<string, unknown>[]> = {};
        for (const [name, col] of collectionsByName) {
          const seen = snapshotSeenIds.get(name) ?? new Set<string>();
          col.pruneSyncedExcept(seen);
          persisted[name] = snapshotBuffer.get(name) ?? [];
        }
        seq = event.seq;
        needsCollectionSnapshot = false;
        const finishedSeq = snapshotSeq;
        const finishedKey = snapshotKey;
        snapshotBuffer = null;
        snapshotSeenIds = null;
        if (storage) {
          void enqueueStorageWrite(async () => {
            await storage.saveSnapshot({
              seq: finishedSeq,
              workspaceKey: finishedKey,
              role,
              collections: persisted,
            });
            tabCoordinator?.broadcast({
              type: "snapshot_applied",
              senderId: tabCoordinator.tabId,
              seq: finishedSeq,
              workspaceKey: finishedKey,
              role,
            });
          });
        }
        notifySession();
        return;
      }
      case "delta": {
        const col = collectionsByName.get(event.change.collection);
        if (col) col.applySyncedChange(event.change);
        if (event.change.seq > seq) seq = event.change.seq;
        const currentSeq = seq;
        if (storage) {
          void enqueueStorageWrite(async () => {
            await storage.saveDelta({ seq: currentSeq, change: event.change });
            tabCoordinator?.broadcast({
              type: "delta_applied",
              senderId: tabCoordinator.tabId,
              seq: currentSeq,
              change: event.change,
            });
          });
        }
        notifySession();
        return;
      }
      case "caught_up": {
        seq = Math.max(seq, event.seq);
        workspaceKey = event.workspaceKey;
        role = event.role;
        reconnectAttempt = 0;
        if (idbStore) {
          const key = workspaceKey;
          const nextRole = role;
          void enqueueStorageWrite(() =>
            idbStore.saveMetadata({ workspaceKey: key, role: nextRole }),
          );
        }
        setStatus("synced");
        void storageQueue.then(() => {
          resolveReady();
        });
        void outboxStore
          .resetRetryDelays()
          .then(() => drainOutbox())
          .catch(() => undefined);
        return;
      }
      case "roster_updated": {
        workspaceKey = event.workspaceKey;
        role = event.role;
        if (idbStore) {
          const key = workspaceKey;
          const nextRole = role;
          void enqueueStorageWrite(() =>
            idbStore.saveMetadata({ workspaceKey: key, role: nextRole }),
          );
        }
        tabCoordinator?.broadcast({
          type: "roster_updated",
          senderId: tabCoordinator.tabId,
          workspaceKey,
          role,
        });
        notifySession();
        return;
      }
    }
  }

  function scheduleReconnect(): void {
    if (!autoReconnect || closed || revoked || !leader) return;
    if (reconnectTimer !== null) return;
    const delay = Math.min(
      reconnectMaxDelayMs,
      reconnectBaseDelayMs * 2 ** Math.min(reconnectAttempt, 6),
    );
    reconnectAttempt += 1;
    reconnectTimer = setTimeout(() => {
      reconnectTimer = null;
      void connectLeaderSocket();
    }, delay);
  }

  async function sendOverSocket(input: WorkspaceMutateInput): Promise<WorkspaceMutateOutput> {
    if (!activeRpcClient) {
      throw new Error("Workspace sync session is not connected.");
    }
    return activeRpcClient.mutate(input);
  }

  function canDrainOutbox(): boolean {
    return (
      !options.outbox &&
      !closed &&
      !revoked &&
      leader &&
      status === "synced" &&
      activeRpcClient !== null &&
      !isBrowserOffline()
    );
  }

  async function drainOutbox(): Promise<void> {
    if (!canDrainOutbox()) {
      return;
    }
    if (draining) {
      drainRequested = true;
      return;
    }
    draining = true;
    try {
      while (canDrainOutbox()) {
        drainRequested = false;
        const entries = await outboxStore.list();
        setPendingCount(entries.length);
        if (entries.length === 0) break;

        const now = Date.now();
        const nextEntry = entries[0];
        if (!nextEntry) break;
        if (nextEntry.nextAttemptAt > now) {
          if (retryDrainTimer === null) {
            retryDrainTimer = setTimeout(
              () => {
                retryDrainTimer = null;
                void drainOutbox();
              },
              Math.max(10, nextEntry.nextAttemptAt - now),
            );
          }
          break;
        }

        const wireInput: WorkspaceMutateInput = {
          mutationId: nextEntry.mutationId,
          type: nextEntry.type,
          payload: nextEntry.payload,
        };

        try {
          const ack = await sendOverSocket(wireInput);
          const changes = ack.deduplicated && ack.seq <= seq ? [] : ack.changes;
          applyMutationAck(nextEntry.mutationId, changes);
          for (const change of changes) {
            if (storage) {
              const deltaSeq = change.seq;
              await enqueueStorageWrite(() => storage.saveDelta({ seq: deltaSeq, change }));
            }
          }
          await outboxStore.remove(nextEntry.mutationId);
          if (ack.seq > seq) {
            seq = ack.seq;
          }
          const remaining = await outboxStore.count();
          setPendingCount(remaining);
          tabCoordinator?.broadcast({
            type: "outbox_settled",
            senderId: tabCoordinator.tabId,
            mutationId: nextEntry.mutationId,
            ack,
            pendingCount: remaining,
          });
          const waiter = mutationWaiters.get(nextEntry.mutationId);
          if (waiter) {
            mutationWaiters.delete(nextEntry.mutationId);
            waiter.resolve(ack);
          }
          notifySession();
        } catch (error) {
          const rejection = classifyWorkspaceMutationRejection(error, {
            mutationId: nextEntry.mutationId,
            type: nextEntry.type,
            payload: nextEntry.payload,
          });
          if (rejection) {
            clearOptimisticEverywhere(nextEntry.mutationId);
            await outboxStore.remove(nextEntry.mutationId);
            const remaining = await outboxStore.count();
            setPendingCount(remaining);
            tabCoordinator?.broadcast({
              type: "outbox_rejected",
              senderId: tabCoordinator.tabId,
              rejection,
              pendingCount: remaining,
            });
            emitRejection(rejection);
            const waiter = mutationWaiters.get(nextEntry.mutationId);
            if (waiter) {
              mutationWaiters.delete(nextEntry.mutationId);
              waiter.reject(new WorkspaceSyncMutationRejectedError(rejection));
            }
            notifySession();
            continue;
          }

          // Transient network/transport error: keep entry in outbox and retry after backoff or reconnect.
          const errObj = error instanceof Error ? error : new Error(String(error));
          const nextAttemptAt = await outboxStore.recordRetry(nextEntry.mutationId, errObj);
          if (status === "synced" && !closed && !revoked && retryDrainTimer === null) {
            retryDrainTimer = setTimeout(
              () => {
                retryDrainTimer = null;
                void drainOutbox();
              },
              Math.max(25, nextAttemptAt - Date.now()),
            );
          }
          break;
        }
      }
    } finally {
      draining = false;
      if (
        drainRequested &&
        !closed &&
        !revoked &&
        leader &&
        status === "synced" &&
        activeRpcClient
      ) {
        drainRequested = false;
        void drainOutbox();
      } else {
        checkIdleWaiters();
      }
    }
  }

  async function connectLeaderSocket(): Promise<void> {
    if (closed || revoked || !leader || connecting) return;
    if (isBrowserOffline()) {
      setStatus("disconnected");
      return;
    }
    connecting = true;
    let connectedSocket: WorkspaceSyncWebSocket | null = null;
    let stream: AsyncIteratorObject<WorkspaceSyncEvent> | null = null;
    try {
      setStatus("connecting");
      const token = await getToken();
      if (closed || revoked || !leader) return;

      const wsUrl = toWebSocketUrl(serviceOrigin, workspaceSyncPath(workspaceId));
      const socket = await connectWebSocket(
        wsUrl,
        [WORKSPACE_SYNC_PROTOCOL, encodeWebSocketSubprotocolToken(token)],
        {
          Authorization: `Bearer ${token}`,
        },
      );
      if (closed || revoked || !leader) {
        socket.close(1000, "closed");
        return;
      }

      connectedSocket = socket;
      activeSocket = socket;
      const link = new WebSocketRPCLink({
        websocket: socket,
      });
      const rpcClient: SyncRpcClient = createORPCClient(link);
      activeRpcClient = rpcClient;

      socket.addEventListener("close", (rawEvent) => {
        if (activeSocket === socket) {
          activeSocket = null;
          activeRpcClient = null;
        }
        if (closed || revoked) return;
        const parsedClose = closeEventSchema.safeParse(rawEvent);
        const code = parsedClose.success ? (parsedClose.data.code ?? 1000) : 1000;
        const reason = parsedClose.success ? (parsedClose.data.reason ?? "") : "";
        if (
          REVOKED_CLOSE_CODES.has(code) ||
          reason === "member_removed" ||
          reason === "workspace_deleted" ||
          reason === "workspace_purged"
        ) {
          void handleRevoked(reason || "access_revoked");
          return;
        }
        setStatus("disconnected");
        scheduleReconnect();
      });

      stream = await rpcClient.sync({ sinceSeq: needsCollectionSnapshot ? 0 : seq });
    } catch {
      if (!closed && !revoked && leader) {
        const wasRevoked = await probeAccessRevocation();
        if (!wasRevoked && !closed && !revoked) {
          setStatus("disconnected");
          scheduleReconnect();
        }
      }
      return;
    } finally {
      connecting = false;
    }

    if (!connectedSocket || !stream) return;
    try {
      for await (const rawEvent of stream) {
        if (closed || revoked || activeSocket !== connectedSocket) break;
        const parsed = workspaceSyncEventSchema.safeParse(rawEvent);
        if (parsed.success) applyEvent(parsed.data);
      }
    } catch {
      // Socket close listener handles disconnect, revocation, and reconnect.
    }
  }

  function handleTabMessage(message: TabSyncMessage): void {
    if (closed || revoked) return;
    switch (message.type) {
      case "hello": {
        if (leader && tabCoordinator) {
          tabCoordinator.broadcast({
            type: "leader_state",
            senderId: tabCoordinator.tabId,
            status,
            seq,
            workspaceKey,
            role,
            pendingCount,
          });
        }
        return;
      }
      case "leader_state": {
        if (leader) return;
        if (message.seq > seq) seq = message.seq;
        if (message.workspaceKey) workspaceKey = message.workspaceKey;
        if (message.role !== null) role = message.role;
        setPendingCount(message.pendingCount);
        setStatus(message.status);
        if (message.status === "synced") {
          void hydrateFromStorage().then(() => {
            resolveReady();
          });
        }
        return;
      }
      case "outbox_enqueued": {
        applyOptimisticOps(message.mutationId, message.optimistic);
        setPendingCount(message.pendingCount);
        notifySession();
        if (leader) {
          void drainOutbox();
        }
        return;
      }
      case "outbox_settled": {
        const { ack } = message;
        applyMutationAck(message.mutationId, ack.deduplicated && ack.seq <= seq ? [] : ack.changes);
        if (message.ack.seq > seq) seq = message.ack.seq;
        setPendingCount(message.pendingCount);
        const waiter = mutationWaiters.get(message.mutationId);
        if (waiter) {
          mutationWaiters.delete(message.mutationId);
          waiter.resolve(message.ack);
        }
        notifySession();
        return;
      }
      case "outbox_rejected": {
        clearOptimisticEverywhere(message.rejection.mutationId);
        setPendingCount(message.pendingCount);
        emitRejection(message.rejection);
        const waiter = mutationWaiters.get(message.rejection.mutationId);
        if (waiter) {
          mutationWaiters.delete(message.rejection.mutationId);
          waiter.reject(new WorkspaceSyncMutationRejectedError(message.rejection));
        }
        notifySession();
        return;
      }
      case "delta_applied": {
        if (leader) return;
        const col = collectionsByName.get(message.change.collection);
        if (col) col.applySyncedChange(message.change);
        if (message.seq > seq) seq = message.seq;
        notifySession();
        return;
      }
      case "snapshot_applied": {
        if (leader) return;
        seq = message.seq;
        workspaceKey = message.workspaceKey;
        if (message.role !== null) role = message.role;
        void hydrateFromStorage().then(() => {
          notifySession();
        });
        return;
      }
      case "roster_updated": {
        workspaceKey = message.workspaceKey;
        role = message.role;
        notifySession();
        return;
      }
      case "access_revoked": {
        void handleRevoked(message.reason, true);
        return;
      }
      case "leader_released": {
        return;
      }
    }
  }

  async function start(): Promise<void> {
    await hydrateFromStorage();
    if (closed || revoked) return;

    if (idbStore && options.broadcastChannel !== null) {
      tabCoordinator = createWorkspaceTabCoordinator({
        channelName,
        idbStore,
        ...(options.broadcastChannel !== undefined && {
          broadcastChannelFactory: options.broadcastChannel,
        }),
        ...(options.leaderLeaseMs !== undefined && { leaseMs: options.leaderLeaseMs }),
        ...(options.leaderHeartbeatMs !== undefined && { heartbeatMs: options.leaderHeartbeatMs }),
        onMessage: handleTabMessage,
        onLeadershipChange: (nextLeader) => {
          if (closed || revoked) return;
          leader = nextLeader;
          notifySession();
          if (nextLeader) {
            void hydrateFromStorage().then(() => {
              void connectLeaderSocket();
            });
          } else if (activeSocket) {
            try {
              activeSocket.close(1000, "leadership_lost");
            } catch {
              // Ignore close errors.
            }
            activeSocket = null;
            activeRpcClient = null;
          }
        },
      });
      leader = await tabCoordinator.start();
      notifySession();
      if (closed || revoked) return;
      if (!leader) return;
    }

    await connectLeaderSocket();
  }

  void start();

  async function mutateOverHttp(input: WorkspaceMutateInput): Promise<WorkspaceMutateOutput> {
    const client = createHttpRpcClient();
    return client.mutate(input);
  }

  const handleBrowserOffline = () => {
    if (closed || revoked || !leader) return;
    clearTimers();
    const staleSocket = activeSocket;
    activeSocket = null;
    activeRpcClient = null;
    setStatus("disconnected");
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

  return {
    workspaceId,
    localReady,
    ready,
    getStatus: () => status,
    getSeq: () => seq,
    getWorkspaceKey: () => workspaceKey,
    getRole: () => role,
    getPendingCount: () => (options.outbox ? options.outbox.pendingCount() : pendingCount),
    isLeader: () => leader,
    getCollection<T extends Record<string, unknown>>(
      descriptor: WorkspaceSyncCollectionDescriptor<T>,
    ): WorkspaceSyncCollection<T> {
      let entry = collectionsByName.get(descriptor.name);
      if (!entry) {
        entry = createInternalCollection(workspaceId, descriptor, notifyCollection);
        collectionsByName.set(descriptor.name, entry);
      }
      const target = entry;
      return descriptor.getCachedFacade
        ? descriptor.getCachedFacade(target, () => createTypedFacade(target, descriptor))
        : createTypedFacade(target, descriptor);
    },
    async mutate(input: WorkspaceClientMutateInput): Promise<WorkspaceMutateOutput> {
      if (closed || revoked) {
        throw new Error("Workspace sync session is closed.");
      }
      const optimisticOps = input.optimistic ?? [];
      // Apply optimistic updates synchronously in the same tick before any await.
      applyOptimisticOps(input.mutationId, optimisticOps);

      // Honor explicit custom outbox port if provided.
      if (options.outbox) {
        try {
          const ack = await options.outbox.enqueue(input, sendOverSocket);
          const changes = ack.deduplicated && ack.seq <= seq ? [] : ack.changes;
          applyMutationAck(input.mutationId, changes);
          for (const change of changes) {
            if (storage) {
              await enqueueStorageWrite(() => storage.saveDelta({ seq: change.seq, change }));
            }
          }
          if (ack.seq > seq) {
            seq = ack.seq;
            notifySession();
          }
          return ack;
        } catch (error) {
          clearOptimisticEverywhere(input.mutationId);
          const rejection = classifyWorkspaceMutationRejection(error, {
            mutationId: input.mutationId,
            type: input.type,
            payload: input.payload,
          });
          if (rejection) {
            emitRejection(rejection);
            throw new WorkspaceSyncMutationRejectedError(rejection);
          }
          throw error;
        }
      }

      // Built-in persistent `@tanstack/offline-transactions` outbox.
      const completionPromise = new Promise<WorkspaceMutateOutput>((resolve, reject) => {
        mutationWaiters.set(input.mutationId, { resolve, reject });
      });

      try {
        await outboxStore.enqueue(input);
      } catch (error) {
        mutationWaiters.delete(input.mutationId);
        clearOptimisticEverywhere(input.mutationId);
        throw error;
      }
      const count = await outboxStore.count();
      setPendingCount(count);
      tabCoordinator?.broadcast({
        type: "outbox_enqueued",
        senderId: tabCoordinator.tabId,
        mutationId: input.mutationId,
        optimistic: [...optimisticOps],
        pendingCount: count,
      });

      if (leader) {
        void drainOutbox();
      }
      return completionPromise;
    },
    mutateOverHttp,
    async query(input: WorkspaceQueryInput): Promise<unknown> {
      if (activeRpcClient) {
        const response = await activeRpcClient.query(input);
        return response.result;
      }
      const httpClient = createHttpRpcClient();
      const response = await httpClient.query(input);
      return response.result;
    },
    reconnect(): void {
      if (closed || revoked || !leader) return;
      clearTimers();
      reconnectAttempt = 0;
      if (activeSocket && status === "synced") {
        void outboxStore
          .resetRetryDelays()
          .then(() => drainOutbox())
          .catch(() => undefined);
        return;
      }
      void connectLeaderSocket();
    },
    waitForOutboxIdle(): Promise<void> {
      if (pendingCount === 0 && !draining) {
        return storageQueue;
      }
      return new Promise<void>((resolve) => {
        idleWaiters.add(resolve);
      });
    },
    async purgeLocalReplica(): Promise<void> {
      await handleRevoked("local_purge");
    },
    onMutationRejected(listener: (rejection: WorkspaceMutationRejection) => void): () => void {
      rejectionListeners.add(listener);
      return () => {
        rejectionListeners.delete(listener);
      };
    },
    subscribe(listener: () => void): () => void {
      sessionListeners.add(listener);
      return () => {
        sessionListeners.delete(listener);
      };
    },
    close(): void {
      if (closed) return;
      closed = true;
      if (offlineEventTarget) {
        offlineEventTarget.removeEventListener("offline", handleBrowserOffline);
      }
      clearTimers();
      setStatus("closed");
      const closeError = new Error("Workspace sync session closed.");
      rejectReady(closeError);
      for (const [, waiter] of mutationWaiters) {
        waiter.reject(closeError);
      }
      mutationWaiters.clear();
      for (const resolve of idleWaiters) resolve();
      idleWaiters.clear();

      if (activeSocket) {
        try {
          activeSocket.close(1000, "client_closed");
        } catch {
          // Ignore close errors on an already-terminated socket.
        }
        activeSocket = null;
        activeRpcClient = null;
      }
      const coordinatorToDispose = tabCoordinator;
      tabCoordinator = null;
      void storageQueue.finally(async () => {
        if (coordinatorToDispose) {
          await coordinatorToDispose.dispose().catch(() => undefined);
        }
        idbStore?.close();
      });
    },
  };
}

export {
  WorkspaceSyncMutationRejectedError,
  type WorkspaceClientMutateInput,
  type WorkspaceMutationRejection,
  type WorkspaceOptimisticOp,
};
export type { WorkspaceSyncPersistedState } from "./workspace-sync-idb.ts";
export type {
  WorkspaceSyncBroadcastChannel,
  WorkspaceSyncBroadcastChannelFactory,
} from "./workspace-tab-coordinator.ts";

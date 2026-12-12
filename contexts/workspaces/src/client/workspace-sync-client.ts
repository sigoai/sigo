import { createORPCClient } from "@orpc/client";
import { RPCLink as FetchRPCLink } from "@orpc/client/fetch";
import { RPCLink as WebSocketRPCLink } from "@orpc/client/websocket";
import type { ContractRouterClient } from "@orpc/contract";
import { createCollection, type Collection } from "@tanstack/db";
import { z } from "zod";

import type { WorkspaceRole } from "../contract.ts";
import {
  WORKSPACE_SYNC_PROTOCOL,
  workspaceSyncEventSchema,
  workspaceSyncPath,
  workspaceSyncRpcBasePath,
  type WorkspaceChangeRecord,
  type WorkspaceMutateInput,
  type WorkspaceMutateOutput,
  type WorkspaceQueryInput,
  type WorkspaceSyncContract,
  type WorkspaceSyncEvent,
} from "../sync-contract.ts";

// Headless Workspace sync client (ADR-0059).
// Wraps TanStack DB behind a narrow collection interface so callers never import `@tanstack/db` directly.
// SIGO-649 runs online with an in-memory replica; storage, outbox, progress, and revocation hooks let SIGO-650
// plug in IndexedDB persistence, `@tanstack/offline-transactions`, and multi-tab coordination without changing callers.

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
  readonly parseEntry: (
    raw: unknown,
  ) => { readonly id: string; readonly item: Record<string, unknown> } | undefined;
}

export interface WorkspaceSyncCollectionDescriptor<
  T extends Record<string, unknown>,
> extends WorkspaceSyncCollectionEntry {
  readonly schema: z.ZodType<T>;
  readonly getKey: (item: T) => string;
}

/** Creates a typed, runtime-validated collection descriptor for `openWorkspaceSyncSession` and `getCollection`. */
export function defineWorkspaceCollection<T extends Record<string, unknown>>(config: {
  readonly name: string;
  readonly schema: z.ZodType<T>;
  readonly getKey: (item: T) => string;
}): WorkspaceSyncCollectionDescriptor<T> {
  return {
    name: config.name,
    schema: config.schema,
    getKey: config.getKey,
    parseEntry: (raw: unknown) => {
      const parsed = config.schema.safeParse(raw);
      if (!parsed.success) return undefined;
      return { id: config.getKey(parsed.data), item: parsed.data };
    },
  };
}

export interface WorkspaceSyncCollection<T extends Record<string, unknown>> {
  readonly name: string;
  get(id: string): T | undefined;
  has(id: string): boolean;
  list(): readonly T[];
  readonly size: number;
  subscribe(listener: () => void): () => void;
  applyOptimisticUpsert(mutationId: string, item: T): void;
  applyOptimisticDelete(mutationId: string, id: string): void;
  clearOptimistic(mutationId: string): void;
}

export type WorkspaceOptimisticOp =
  | {
      readonly collection: string;
      readonly op: "upsert";
      readonly item: Record<string, unknown>;
    }
  | {
      readonly collection: string;
      readonly op: "delete";
      readonly id: string;
    };

export interface WorkspaceClientMutateInput extends WorkspaceMutateInput {
  readonly optimistic?: readonly WorkspaceOptimisticOp[] | undefined;
}

export interface WorkspaceSyncProgress {
  readonly loaded: number;
  readonly total: number;
}

/** Extension point for SIGO-650 (IndexedDB replica persistence). */
export interface WorkspaceSyncStoragePort {
  loadInitialState(): Promise<{
    readonly seq: number;
    readonly workspaceKey: string;
    readonly collections: Readonly<Record<string, readonly Record<string, unknown>[]>>;
  } | null>;
  saveSnapshot(input: {
    readonly seq: number;
    readonly workspaceKey: string;
    readonly collections: Readonly<Record<string, readonly Record<string, unknown>[]>>;
  }): Promise<void>;
  saveDelta(input: { readonly seq: number; readonly change: WorkspaceChangeRecord }): Promise<void>;
  clear(): Promise<void>;
}

/** Extension point for SIGO-650 (`@tanstack/offline-transactions` persistent outbox). */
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
  readonly onProgress?: ((progress: WorkspaceSyncProgress) => void) | undefined;
  readonly onStatusChange?: ((status: WorkspaceSyncStatus) => void) | undefined;
  readonly onAccessRevoked?: ((reason: string) => void) | undefined;
}

export interface WorkspaceSyncSession {
  readonly workspaceId: string;
  /** Resolves once the initial snapshot or delta catch-up completes. */
  readonly ready: Promise<void>;
  getStatus(): WorkspaceSyncStatus;
  getSeq(): number;
  getWorkspaceKey(): string;
  getRole(): WorkspaceRole | null;
  getCollection<T extends Record<string, unknown>>(
    descriptor: WorkspaceSyncCollectionDescriptor<T>,
  ): WorkspaceSyncCollection<T>;
  mutate(input: WorkspaceClientMutateInput): Promise<WorkspaceMutateOutput>;
  mutateOverHttp(input: WorkspaceMutateInput): Promise<WorkspaceMutateOutput>;
  query(input: WorkspaceQueryInput): Promise<unknown>;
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

interface InternalCollectionState {
  readonly entry: WorkspaceSyncCollectionEntry;
  readonly tanstack: Collection<Record<string, unknown>, string>;
  readonly syncedRows: Map<string, Record<string, unknown>>;
  readonly renderedKeys: Set<string>;
  readonly optimisticOrder: string[];
  readonly optimisticByMutation: Map<
    string,
    Array<
      | { readonly op: "upsert"; readonly id: string; readonly item: Record<string, unknown> }
      | { readonly op: "delete"; readonly id: string }
    >
  >;
  readonly listeners: Set<() => void>;
  writer: SyncWriter<Record<string, unknown>> | null;
  recomputeKeys(ids: Iterable<string>): void;
  replaceAllSynced(items: readonly Record<string, unknown>[]): void;
  applySyncedChange(change: WorkspaceChangeRecord): void;
  applyOptimistic(
    mutationId: string,
    op:
      | { readonly op: "upsert"; readonly item: Record<string, unknown> }
      | { readonly op: "delete"; readonly id: string },
  ): void;
  clearOptimistic(mutationId: string): void;
  clearAll(): void;
}

const recordSchema = z.record(z.string(), z.unknown());
const closeEventSchema = z.object({
  code: z.number().optional(),
  reason: z.string().optional(),
});

// Internal registry allowing `@sigo/workspaces/headless` to bridge `useLiveQuery` onto the underlying
// TanStack DB collection without ever exposing TanStack DB types outside `@sigo/workspaces`.
const internalCollectionByFacade = new WeakMap<
  object,
  Collection<Record<string, unknown>, string>
>();

/** @internal Used only by `contexts/workspaces/src/headless/` to bind `@tanstack/react-db` `useLiveQuery`. */
export function getInternalTanStackCollection(
  collection: object,
): Collection<Record<string, unknown>, string> | undefined {
  return internalCollectionByFacade.get(collection);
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
  const facade: WorkspaceSyncCollection<T> = {
    name: descriptor.name,
    get: (id) => {
      const value = state.tanstack.get(id);
      if (!value) return undefined;
      const parsed = descriptor.schema.safeParse(stripVirtualProps(value));
      return parsed.success ? parsed.data : undefined;
    },
    has: (id) => state.tanstack.has(id),
    list: () => {
      const items: T[] = [];
      for (const value of state.tanstack.values()) {
        const parsed = descriptor.schema.safeParse(stripVirtualProps(value));
        if (parsed.success) items.push(parsed.data);
      }
      return items;
    },
    get size() {
      return state.tanstack.size;
    },
    subscribe: (listener) => {
      state.listeners.add(listener);
      return () => {
        state.listeners.delete(listener);
      };
    },
    applyOptimisticUpsert: (mutationId, item) =>
      state.applyOptimistic(mutationId, { op: "upsert", item }),
    applyOptimisticDelete: (mutationId, id) =>
      state.applyOptimistic(mutationId, { op: "delete", id }),
    clearOptimistic: (mutationId) => state.clearOptimistic(mutationId),
  };
  internalCollectionByFacade.set(facade, state.tanstack);
  return facade;
}

function createInternalCollection(
  workspaceId: string,
  entry: WorkspaceSyncCollectionEntry,
): InternalCollectionState {
  const syncedRows = new Map<string, Record<string, unknown>>();
  const renderedKeys = new Set<string>();
  const optimisticOrder: string[] = [];
  const optimisticByMutation = new Map<
    string,
    Array<
      | { readonly op: "upsert"; readonly id: string; readonly item: Record<string, unknown> }
      | { readonly op: "delete"; readonly id: string }
    >
  >();
  const listeners = new Set<() => void>();

  let writer: SyncWriter<Record<string, unknown>> | null = null;

  const tanstack = createCollection<Record<string, unknown>, string>({
    id: `workspace:${workspaceId}:${entry.name}`,
    getKey: (item) => {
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
        markReady();
      },
    },
  });

  function notify(): void {
    for (const listener of listeners) listener();
  }

  function computeEffective(id: string): Record<string, unknown> | undefined {
    let current = syncedRows.get(id);
    for (const mutationId of optimisticOrder) {
      const ops = optimisticByMutation.get(mutationId);
      if (!ops) continue;
      for (const op of ops) {
        if (op.id !== id) continue;
        current = op.op === "upsert" ? op.item : undefined;
      }
    }
    return current;
  }

  function recomputeKeys(ids: Iterable<string>): void {
    if (!writer) return;
    const uniqueIds = [...new Set(ids)];
    if (uniqueIds.length === 0) return;

    writer.begin();
    for (const id of uniqueIds) {
      const next = computeEffective(id);
      const existed = renderedKeys.has(id);
      if (next !== undefined) {
        writer.write({ type: existed ? "update" : "insert", value: next });
        renderedKeys.add(id);
      } else if (existed) {
        writer.write({ type: "delete", key: id });
        renderedKeys.delete(id);
      }
    }
    writer.commit();
    notify();
  }

  function replaceAllSynced(items: readonly Record<string, unknown>[]): void {
    syncedRows.clear();
    for (const raw of items) {
      const parsed = entry.parseEntry(raw);
      if (!parsed) continue;
      syncedRows.set(parsed.id, parsed.item);
    }

    if (!writer) {
      notify();
      return;
    }

    const allKeys = new Set<string>(syncedRows.keys());
    for (const mutationId of optimisticOrder) {
      for (const op of optimisticByMutation.get(mutationId) ?? []) {
        allKeys.add(op.id);
      }
    }

    writer.begin({ snapshot: true });
    renderedKeys.clear();
    for (const id of allKeys) {
      const next = computeEffective(id);
      if (next !== undefined) {
        writer.write({ type: "insert", value: next });
        renderedKeys.add(id);
      }
    }
    writer.commit();
    writer.markReady();
    notify();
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
      | { readonly op: "delete"; readonly id: string },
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
    } else {
      ops.push({ op: "delete", id: op.id });
      recomputeKeys([op.id]);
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
    syncedRows.clear();
    optimisticByMutation.clear();
    optimisticOrder.length = 0;
    if (writer) {
      writer.begin({ snapshot: true });
      renderedKeys.clear();
      writer.commit();
    } else {
      renderedKeys.clear();
    }
    notify();
  }

  return {
    entry,
    tanstack,
    syncedRows,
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
    recomputeKeys,
    replaceAllSynced,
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

function toWebSocketUrl(serviceOrigin: string, path: string): string {
  const url = new URL(path, serviceOrigin);
  url.protocol = url.protocol === "https:" ? "wss:" : "ws:";
  return url.href;
}

const REVOKED_CLOSE_CODES = new Set([4403, 4404]);

/**
 * Opens a live sync session for one Workspace against `WorkspaceStore` (`/v1/workspaces/:id/sync`),
 * hydrating its TanStack DB collections and streaming mutations & broadcasts over the same WebSocket.
 */
export function openWorkspaceSyncSession(
  options: OpenWorkspaceSyncSessionOptions,
): WorkspaceSyncSession {
  const { workspaceId, serviceOrigin, getToken } = options;
  const connectWebSocket = options.connectWebSocket ?? defaultConnectWebSocket;
  const collectionsByName = new Map<string, InternalCollectionState>();
  for (const entry of options.collections) {
    collectionsByName.set(entry.name, createInternalCollection(workspaceId, entry));
  }

  let status: WorkspaceSyncStatus = "connecting";
  let seq = 0;
  let workspaceKey = "";
  let role: WorkspaceRole | null = null;
  let activeSocket: WorkspaceSyncWebSocket | null = null;
  let activeRpcClient: SyncRpcClient | null = null;
  let closed = false;

  // Snapshot assembly buffer while streaming snapshot_start -> snapshot_chunk* -> snapshot_end.
  let snapshotBuffer: Map<string, Record<string, unknown>[]> | null = null;
  let snapshotSeq = 0;
  let snapshotKey = "";
  let snapshotTotal = 0;
  let snapshotLoaded = 0;

  const sessionListeners = new Set<() => void>();
  function notifySession(): void {
    for (const listener of sessionListeners) listener();
  }

  function setStatus(next: WorkspaceSyncStatus): void {
    if (status === next) return;
    status = next;
    options.onStatusChange?.(next);
    notifySession();
  }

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

  function applyEvent(event: WorkspaceSyncEvent): void {
    switch (event.type) {
      case "snapshot_start": {
        snapshotBuffer = new Map();
        for (const name of collectionsByName.keys()) {
          snapshotBuffer.set(name, []);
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
        if (!snapshotBuffer) return;
        let list = snapshotBuffer.get(event.collection);
        if (!list) {
          list = [];
          snapshotBuffer.set(event.collection, list);
        }
        for (const item of event.items) {
          const parsed = recordSchema.safeParse(item);
          if (parsed.success) {
            list.push(parsed.data);
          }
        }
        snapshotLoaded += event.items.length;
        options.onProgress?.({ loaded: snapshotLoaded, total: snapshotTotal });
        return;
      }
      case "snapshot_end": {
        if (!snapshotBuffer) return;
        const persisted: Record<string, readonly Record<string, unknown>[]> = {};
        for (const [name, col] of collectionsByName) {
          const items = snapshotBuffer.get(name) ?? [];
          col.replaceAllSynced(items);
          persisted[name] = items;
        }
        seq = event.seq;
        snapshotBuffer = null;
        if (options.storage) {
          void options.storage.saveSnapshot({
            seq: snapshotSeq,
            workspaceKey: snapshotKey,
            collections: persisted,
          });
        }
        notifySession();
        return;
      }
      case "delta": {
        const col = collectionsByName.get(event.change.collection);
        if (col) col.applySyncedChange(event.change);
        if (event.change.seq > seq) seq = event.change.seq;
        if (options.storage) {
          void options.storage.saveDelta({ seq, change: event.change });
        }
        notifySession();
        return;
      }
      case "caught_up": {
        seq = Math.max(seq, event.seq);
        workspaceKey = event.workspaceKey;
        role = event.role;
        setStatus("synced");
        resolveReady();
        return;
      }
      case "roster_updated": {
        workspaceKey = event.workspaceKey;
        role = event.role;
        notifySession();
        return;
      }
    }
  }

  async function start(): Promise<void> {
    try {
      if (options.storage) {
        const cached = await options.storage.loadInitialState();
        if (cached && !closed) {
          seq = cached.seq;
          workspaceKey = cached.workspaceKey;
          for (const [name, col] of collectionsByName) {
            const items = cached.collections[name];
            if (items) col.replaceAllSynced(items);
          }
          notifySession();
        }
      }

      if (closed) return;

      const token = await getToken();
      if (closed) return;

      const wsUrl = toWebSocketUrl(serviceOrigin, workspaceSyncPath(workspaceId));
      const socket = await connectWebSocket(wsUrl, [WORKSPACE_SYNC_PROTOCOL, token], {
        Authorization: `Bearer ${token}`,
      });
      if (closed) {
        socket.close(1000, "closed");
        return;
      }

      activeSocket = socket;
      const link = new WebSocketRPCLink({
        websocket: socket,
      });
      const rpcClient: SyncRpcClient = createORPCClient(link);
      activeRpcClient = rpcClient;

      socket.addEventListener("close", (rawEvent) => {
        if (closed) return;
        activeSocket = null;
        activeRpcClient = null;
        const parsedClose = closeEventSchema.safeParse(rawEvent);
        const code = parsedClose.success ? (parsedClose.data.code ?? 1000) : 1000;
        const reason = parsedClose.success ? (parsedClose.data.reason ?? "") : "";
        if (
          REVOKED_CLOSE_CODES.has(code) ||
          reason === "member_removed" ||
          reason === "workspace_deleted" ||
          reason === "workspace_purged"
        ) {
          for (const col of collectionsByName.values()) col.clearAll();
          if (options.storage) void options.storage.clear();
          setStatus("revoked");
          options.onAccessRevoked?.(reason || "access_revoked");
          rejectReady(new Error(reason || "access_revoked"));
          return;
        }
        setStatus("disconnected");
        rejectReady(new Error(`Sync WebSocket closed (${String(code)})`));
      });

      const stream = await rpcClient.sync({ sinceSeq: seq });
      for await (const rawEvent of stream) {
        if (closed) break;
        const parsed = workspaceSyncEventSchema.safeParse(rawEvent);
        if (parsed.success) applyEvent(parsed.data);
      }
    } catch (error) {
      if (!closed) {
        setStatus("disconnected");
        rejectReady(error);
      }
    }
  }

  void start();

  async function sendOverSocket(input: WorkspaceMutateInput): Promise<WorkspaceMutateOutput> {
    if (!activeRpcClient) {
      throw new Error("Workspace sync session is not connected.");
    }
    return activeRpcClient.mutate(input);
  }

  async function mutateOverHttp(input: WorkspaceMutateInput): Promise<WorkspaceMutateOutput> {
    const token = await getToken();
    const fetchImpl = options.fetch ?? globalThis.fetch;
    const link = new FetchRPCLink({
      url: new URL(workspaceSyncRpcBasePath(workspaceId), serviceOrigin).href,
      headers: () => ({ Authorization: `Bearer ${token}` }),
      fetch: (request, init) => fetchImpl(request, init),
    });
    const client: SyncRpcClient = createORPCClient(link);
    return client.mutate(input);
  }

  return {
    workspaceId,
    ready,
    getStatus: () => status,
    getSeq: () => seq,
    getWorkspaceKey: () => workspaceKey,
    getRole: () => role,
    getCollection<T extends Record<string, unknown>>(
      descriptor: WorkspaceSyncCollectionDescriptor<T>,
    ): WorkspaceSyncCollection<T> {
      let entry = collectionsByName.get(descriptor.name);
      if (!entry) {
        entry = createInternalCollection(workspaceId, descriptor);
        collectionsByName.set(descriptor.name, entry);
      }
      return createTypedFacade(entry, descriptor);
    },
    async mutate(input: WorkspaceClientMutateInput): Promise<WorkspaceMutateOutput> {
      const optimisticOps = input.optimistic ?? [];
      const touchedCollections = new Set<InternalCollectionState>();

      // Apply optimistic updates synchronously in the same tick before any await.
      for (const op of optimisticOps) {
        const col = collectionsByName.get(op.collection);
        if (!col) continue;
        touchedCollections.add(col);
        if (op.op === "upsert") {
          col.applyOptimistic(input.mutationId, { op: "upsert", item: op.item });
        } else {
          col.applyOptimistic(input.mutationId, { op: "delete", id: op.id });
        }
      }

      const wireInput: WorkspaceMutateInput = {
        mutationId: input.mutationId,
        type: input.type,
        payload: input.payload,
      };

      try {
        const ack = options.outbox
          ? await options.outbox.enqueue(input, sendOverSocket)
          : await sendOverSocket(wireInput);

        // Apply server-confirmed changes and drop the optimistic overlay atomically per collection.
        for (const change of ack.changes) {
          const col = collectionsByName.get(change.collection);
          if (col) col.applySyncedChange(change);
          if (options.storage) {
            void options.storage.saveDelta({ seq: change.seq, change });
          }
        }
        for (const col of touchedCollections) {
          col.clearOptimistic(input.mutationId);
        }
        if (ack.seq > seq) {
          seq = ack.seq;
          notifySession();
        }
        return ack;
      } catch (error) {
        for (const col of touchedCollections) {
          col.clearOptimistic(input.mutationId);
        }
        throw error;
      }
    },
    mutateOverHttp,
    async query(input: WorkspaceQueryInput): Promise<unknown> {
      if (!activeRpcClient) {
        throw new Error("Workspace sync session is not connected.");
      }
      const response = await activeRpcClient.query(input);
      return response.result;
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
      setStatus("closed");
      if (activeSocket) {
        try {
          activeSocket.close(1000, "client_closed");
        } catch {
          // Ignore close errors on an already-terminated socket.
        }
        activeSocket = null;
        activeRpcClient = null;
      }
    },
  };
}

import { openDB, type DBSchema, type IDBPDatabase } from "idb";
import { z } from "zod";

// IndexedDB persistence for client-side Yjs document state (ADR-0060).
// Database `sigo-collab-docs` v2, store `documents`, keyed by principal, generation and room with a `by_workspace` index
// so revoking Workspace access or signing out can wipe all local Yjs state cleanly.

export const COLLAB_IDB_NAME: string = "sigo-collab-docs";
export const COLLAB_IDB_VERSION: number = 2;

export interface CollabPersistedDocument {
  readonly state: Uint8Array;
  readonly generation?: number | undefined;
  readonly syncedBase?: Uint8Array | undefined;
}

interface CollabDocumentRecord {
  readonly scope?: CollabScope;
  readonly key: string;
  readonly workspaceId: string;
  readonly roomId: string;
  readonly state: Uint8Array;
  readonly generation?: number | undefined;
  readonly syncedBase?: Uint8Array | undefined;
  readonly updatedAt: number;
}

const collabStateBytesSchema = z
  .custom<Uint8Array | ArrayBuffer | ArrayBufferView>(
    (value) =>
      value instanceof Uint8Array || value instanceof ArrayBuffer || ArrayBuffer.isView(value),
    "Expected binary Yjs state bytes.",
  )
  .transform((value): Uint8Array => {
    if (value instanceof Uint8Array) return new Uint8Array(value);
    if (value instanceof ArrayBuffer) return new Uint8Array(value);
    return new Uint8Array(value.buffer, value.byteOffset, value.byteLength);
  });

const collabDocumentRecordSchema = z.object({
  scope: z
    .object({
      serviceOrigin: z.string(),
      workspaceId: z.string(),
      accountId: z.string(),
      recoveryGeneration: z.int().positive(),
    })
    .optional(),
  key: z.string().min(1),
  workspaceId: z.string().min(1),
  roomId: z.string().min(1),
  state: collabStateBytesSchema,
  generation: z.number().int().positive().optional(),
  syncedBase: collabStateBytesSchema.optional(),
  updatedAt: z.number().finite(),
});

interface CollabIdbSchema extends DBSchema {
  documents: {
    key: string;
    value: CollabDocumentRecord;
    indexes: {
      by_workspace: string;
    };
  };
}

export interface CollabPersistencePort {
  load(workspaceId: string, roomId: string): Promise<Uint8Array | null>;
  save(workspaceId: string, roomId: string, state: Uint8Array): Promise<void>;
  loadRecord?(workspaceId: string, roomId: string): Promise<CollabPersistedDocument | null>;
  saveRecord?(workspaceId: string, roomId: string, record: CollabPersistedDocument): Promise<void>;
  /** Compare and write in one transaction when a sync spans a network request. */
  saveIfUnchanged?(
    workspaceId: string,
    roomId: string,
    previous: CollabPersistedDocument | null,
    record: CollabPersistedDocument,
    signal?: AbortSignal,
  ): Promise<boolean>;
  listWorkspaceDocuments?(
    workspaceId: string,
  ): Promise<readonly { readonly roomId: string; readonly state: Uint8Array }[]>;
  deleteDocument(workspaceId: string, roomId: string): Promise<void>;
  clearWorkspace(workspaceId: string): Promise<void>;
  clearAll(): Promise<void>;
}

function sameBytes(left: Uint8Array | undefined, right: Uint8Array | undefined): boolean {
  if (!left || !right) return left === right;
  if (left.byteLength !== right.byteLength) return false;
  for (let index = 0; index < left.byteLength; index++) {
    if (left[index] !== right[index]) return false;
  }
  return true;
}

export function sameDocument(
  left: CollabPersistedDocument | null,
  right: CollabPersistedDocument | null,
): boolean {
  if (!left || !right) return left === right;
  return (
    left.generation === right.generation &&
    sameBytes(left.state, right.state) &&
    sameBytes(left.syncedBase, right.syncedBase)
  );
}

export interface CollabScope {
  readonly workspaceId: string;
  readonly serviceOrigin: string;
  readonly accountId: string;
  readonly recoveryGeneration: number;
}

function docKey(workspaceId: string, roomId: string, scope?: CollabScope) {
  return JSON.stringify([
    scope?.serviceOrigin,
    scope?.accountId,
    workspaceId,
    scope?.recoveryGeneration,
    roomId,
  ]);
}

interface CollabBinding {
  scope: CollabScope;
  controller: AbortController;
  access: AbortController;
  persistence: CollabPersistencePort;
}
const bindings = new Map<string, CollabBinding>();

const listeners = new Set<() => void>();
export function subscribeCollabScopes(listener: () => void): () => void {
  listeners.add(listener);
  return () => void listeners.delete(listener);
}

export function collabScopeKey(workspaceId: string): string {
  const scope = bindings.get(workspaceId)?.scope;
  return scope
    ? JSON.stringify([scope.serviceOrigin, scope.accountId, scope.recoveryGeneration])
    : "unbound";
}

export function bindCollabWorkspace(input: CollabScope): void {
  const { workspaceId, accountId, recoveryGeneration } = input;
  const serviceOrigin = new URL(input.serviceOrigin).origin;
  if (
    !workspaceId ||
    !accountId ||
    !Number.isSafeInteger(recoveryGeneration) ||
    recoveryGeneration < 1
  )
    throw new Error("Invalid collaboration scope.");
  const previous = bindings.get(workspaceId);
  const sameOwner =
    previous?.scope.accountId === accountId && previous.scope.serviceOrigin === serviceOrigin;
  if (sameOwner && previous.scope.recoveryGeneration >= recoveryGeneration) return;
  const scope = { workspaceId, accountId, serviceOrigin, recoveryGeneration };
  const controller = new AbortController();
  const access = sameOwner ? previous.access : new AbortController();
  if (!sameOwner) previous?.access.abort();
  bindings.set(workspaceId, {
    access,
    scope,
    controller,
    persistence: createIndexedDbCollabPersistence(COLLAB_IDB_NAME, scope, access.signal),
  });
  previous?.controller.abort(sameOwner ? "restored" : "revoked");
  for (const listener of listeners) listener();
}

export function collabBinding(
  workspaceId: string,
  serviceOrigin?: string,
): CollabBinding | undefined {
  const binding = bindings.get(workspaceId);
  if (binding && serviceOrigin && binding.scope.serviceOrigin !== new URL(serviceOrigin).origin)
    throw new Error("Workspace service changed. Reopen the Workspace.");
  return binding;
}

async function openCollabDb(dbName: string): Promise<IDBPDatabase<CollabIdbSchema> | null> {
  if (Reflect.get(globalThis, "indexedDB") === undefined) return null;
  return openDB<CollabIdbSchema>(dbName, COLLAB_IDB_VERSION, {
    upgrade(db) {
      if (!db.objectStoreNames.contains("documents")) {
        const store = db.createObjectStore("documents", { keyPath: "key" });
        store.createIndex("by_workspace", "workspaceId");
      }
    },
  });
}

/** Creates an IndexedDB-backed `CollabPersistencePort` (works in browsers and Node with `fake-indexeddb`). */
export function createIndexedDbCollabPersistence(
  dbName: string = COLLAB_IDB_NAME,
  scope?: CollabScope,
  signal?: AbortSignal,
): CollabPersistencePort {
  const loadRecord = async (
    workspaceId: string,
    roomId: string,
  ): Promise<CollabPersistedDocument | null> => {
    const db = await openCollabDb(dbName);
    if (!db) return null;
    const key = docKey(workspaceId, roomId, scope);
    try {
      const raw: unknown = await db.get("documents", key);
      if (raw === undefined) return null;
      const parsed = collabDocumentRecordSchema.safeParse(raw);
      if (
        !parsed.success ||
        parsed.data.key !== key ||
        parsed.data.workspaceId !== workspaceId ||
        parsed.data.roomId !== roomId
      ) {
        try {
          await db.delete("documents", key);
        } catch {
          // Best-effort eviction of corrupt IndexedDB document entry.
        }
        return null;
      }
      return {
        state: parsed.data.state,
        ...(parsed.data.generation !== undefined && { generation: parsed.data.generation }),
        ...(parsed.data.syncedBase !== undefined && { syncedBase: parsed.data.syncedBase }),
      };
    } finally {
      db.close();
    }
  };

  const writeRecord = async (
    workspaceId: string,
    roomId: string,
    record: CollabPersistedDocument,
    previous?: CollabPersistedDocument | null,
    syncSignal?: AbortSignal,
  ): Promise<boolean> => {
    const db = await openCollabDb(dbName);
    if (!db) return false;
    try {
      const key = docKey(workspaceId, roomId, scope);
      const tx = db.transaction("documents", "readwrite");
      // A failed request also rejects the transaction's completion promise.
      void tx.done.catch(() => undefined);
      if (previous !== undefined) {
        const raw = await tx.store.get(key);
        const current = raw === undefined ? null : collabDocumentRecordSchema.safeParse(raw).data;
        if (current === undefined || !sameDocument(current, previous)) {
          await tx.done;
          return false;
        }
      }
      if (signal?.aborted || syncSignal?.aborted) {
        await tx.done;
        return false;
      }
      await tx.store.put({
        ...(scope && { scope }),
        key,
        workspaceId,
        roomId,
        state: new Uint8Array(record.state),
        ...(record.generation !== undefined && { generation: record.generation }),
        ...(record.syncedBase !== undefined && { syncedBase: new Uint8Array(record.syncedBase) }),
        updatedAt: Date.now(),
      });
      await tx.done;
      return true;
    } finally {
      db.close();
    }
  };

  return {
    async load(workspaceId, roomId) {
      const record = await loadRecord(workspaceId, roomId);
      return record ? record.state : null;
    },

    async save(workspaceId, roomId, state) {
      await writeRecord(workspaceId, roomId, { state });
    },

    loadRecord,
    async saveRecord(workspaceId, roomId, record) {
      await writeRecord(workspaceId, roomId, record);
    },
    saveIfUnchanged(workspaceId, roomId, previous, record, syncSignal) {
      return writeRecord(workspaceId, roomId, record, previous, syncSignal);
    },

    async listWorkspaceDocuments(workspaceId) {
      const db = await openCollabDb(dbName);
      if (!db) return [];
      try {
        const rows: unknown[] = await db.getAllFromIndex("documents", "by_workspace", workspaceId);
        const result: Array<{ readonly roomId: string; readonly state: Uint8Array }> = [];
        for (const raw of rows) {
          const parsed = collabDocumentRecordSchema.safeParse(raw);
          if (
            !parsed.success ||
            parsed.data.workspaceId !== workspaceId ||
            parsed.data.key !== docKey(workspaceId, parsed.data.roomId, scope)
          )
            continue;
          result.push({ roomId: parsed.data.roomId, state: parsed.data.state });
        }
        return result;
      } finally {
        db.close();
      }
    },

    async deleteDocument(workspaceId, roomId) {
      const db = await openCollabDb(dbName);
      if (!db) return;
      try {
        await db.delete("documents", docKey(workspaceId, roomId, scope));
      } finally {
        db.close();
      }
    },

    async clearWorkspace(workspaceId) {
      const db = await openCollabDb(dbName);
      if (!db) return;
      try {
        const tx = db.transaction("documents", "readwrite");
        const keys = await tx.store.index("by_workspace").getAllKeys(workspaceId);
        for (const key of keys) {
          await tx.store.delete(key);
        }
        await tx.done;
      } finally {
        db.close();
      }
    },

    async clearAll() {
      const db = await openCollabDb(dbName);
      if (!db) return;
      try {
        await db.clear("documents");
      } finally {
        db.close();
      }
    },
  };
}

const defaultPersistence: CollabPersistencePort = createIndexedDbCollabPersistence();

/** Deletes all locally persisted Yjs state for a single Workspace (call on member removal or Workspace purge). */
export async function clearWorkspaceCollabStorage(
  workspaceId: string,
  persistence: CollabPersistencePort = defaultPersistence,
): Promise<void> {
  bindings.get(workspaceId)?.access.abort();
  bindings.get(workspaceId)?.controller.abort("revoked");
  bindings.delete(workspaceId);
  await persistence.clearWorkspace(workspaceId);
}

/** Deletes all locally persisted Yjs state across all Workspaces (call on Account sign-out). */
export async function clearAllCollabStorage(
  persistence: CollabPersistencePort = defaultPersistence,
): Promise<void> {
  for (const binding of bindings.values()) {
    binding.access.abort();
    binding.controller.abort("revoked");
  }
  bindings.clear();
  await persistence.clearAll();
}

/** Deletes the locally persisted Yjs state for a single rich-text room. */
export async function deleteCollabDocumentStorage(
  workspaceId: string,
  roomId: string,
  persistence: CollabPersistencePort = getDefaultCollabPersistence(workspaceId),
): Promise<void> {
  await persistence.deleteDocument(workspaceId, roomId);
}

/** Reports whether this device already holds locally persisted Yjs state for `(workspaceId, roomId)`. */
export async function hasLocalCollabDocument(
  workspaceId: string,
  roomId: string,
  persistence: CollabPersistencePort = getDefaultCollabPersistence(workspaceId),
): Promise<boolean> {
  const saved = await persistence.load(workspaceId, roomId);
  return saved !== null && saved.byteLength > 0;
}

export function getDefaultCollabPersistence(workspaceId: string): CollabPersistencePort {
  return bindings.get(workspaceId)?.persistence ?? defaultPersistence;
}

export interface CollabDraftRef {
  readonly sourceGeneration: number;
  readonly roomId: string;
}
export async function listCollabDrafts(workspaceId: string): Promise<CollabDraftRef[]> {
  const binding = bindings.get(workspaceId);
  if (!binding) return [];
  const db = await openCollabDb(COLLAB_IDB_NAME);
  if (!db) return [];
  try {
    const refs: CollabDraftRef[] = [];
    let cursor = await db
      .transaction("documents")
      .store.index("by_workspace")
      .openCursor(workspaceId);
    while (cursor) {
      const entry = collabDocumentRecordSchema.safeParse(cursor.value).data;
      const source = entry?.scope;
      if (
        entry &&
        source &&
        source.workspaceId === workspaceId &&
        source.serviceOrigin === binding.scope.serviceOrigin &&
        source.accountId === binding.scope.accountId &&
        source.recoveryGeneration < binding.scope.recoveryGeneration &&
        entry.key === docKey(workspaceId, entry.roomId, source) &&
        !sameBytes(entry.state, entry.syncedBase)
      ) {
        refs.push({ roomId: entry.roomId, sourceGeneration: source.recoveryGeneration });
      }
      cursor = await cursor.continue();
    }
    return binding.controller.signal.aborted ? [] : refs;
  } finally {
    db.close();
  }
}

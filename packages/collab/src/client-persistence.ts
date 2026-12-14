import { openDB, type DBSchema, type IDBPDatabase } from "idb";
import { z } from "zod";

// IndexedDB persistence for client-side Yjs document state (ADR-0060).
// Database `sigo-collab-docs` v1, store `documents`, keyed by `<workspaceId>/<roomId>` with a `by_workspace` index
// so revoking Workspace access or signing out can wipe all local Yjs state cleanly.

export const COLLAB_IDB_NAME: string = "sigo-collab-docs";
export const COLLAB_IDB_VERSION: number = 1;

export interface CollabPersistedDocument {
  readonly state: Uint8Array;
  readonly generation?: number | undefined;
  readonly syncedBase?: Uint8Array | undefined;
}

interface CollabDocumentRecord {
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
  listWorkspaceDocuments?(
    workspaceId: string,
  ): Promise<readonly { readonly roomId: string; readonly state: Uint8Array }[]>;
  deleteDocument(workspaceId: string, roomId: string): Promise<void>;
  clearWorkspace(workspaceId: string): Promise<void>;
  clearAll(): Promise<void>;
}

function docKey(workspaceId: string, roomId: string): string {
  return `${workspaceId}/${roomId}`;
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
): CollabPersistencePort {
  const loadRecord = async (
    workspaceId: string,
    roomId: string,
  ): Promise<CollabPersistedDocument | null> => {
    const db = await openCollabDb(dbName);
    if (!db) return null;
    const key = docKey(workspaceId, roomId);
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

  const saveRecord = async (
    workspaceId: string,
    roomId: string,
    record: CollabPersistedDocument,
  ): Promise<void> => {
    const db = await openCollabDb(dbName);
    if (!db) return;
    try {
      await db.put("documents", {
        key: docKey(workspaceId, roomId),
        workspaceId,
        roomId,
        state: new Uint8Array(record.state),
        ...(record.generation !== undefined && { generation: record.generation }),
        ...(record.syncedBase !== undefined && { syncedBase: new Uint8Array(record.syncedBase) }),
        updatedAt: Date.now(),
      });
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
      await saveRecord(workspaceId, roomId, { state });
    },

    loadRecord,
    saveRecord,

    async listWorkspaceDocuments(workspaceId) {
      const db = await openCollabDb(dbName);
      if (!db) return [];
      try {
        const rows: unknown[] = await db.getAllFromIndex("documents", "by_workspace", workspaceId);
        const result: Array<{ readonly roomId: string; readonly state: Uint8Array }> = [];
        for (const raw of rows) {
          const parsed = collabDocumentRecordSchema.safeParse(raw);
          if (!parsed.success || parsed.data.workspaceId !== workspaceId) continue;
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
        await db.delete("documents", docKey(workspaceId, roomId));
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
  await persistence.clearWorkspace(workspaceId);
}

/** Deletes all locally persisted Yjs state across all Workspaces (call on Account sign-out). */
export async function clearAllCollabStorage(
  persistence: CollabPersistencePort = defaultPersistence,
): Promise<void> {
  await persistence.clearAll();
}

/** Deletes the locally persisted Yjs state for a single rich-text room. */
export async function deleteCollabDocumentStorage(
  workspaceId: string,
  roomId: string,
  persistence: CollabPersistencePort = defaultPersistence,
): Promise<void> {
  await persistence.deleteDocument(workspaceId, roomId);
}

/** Reports whether this device already holds locally persisted Yjs state for `(workspaceId, roomId)`. */
export async function hasLocalCollabDocument(
  workspaceId: string,
  roomId: string,
  persistence: CollabPersistencePort = defaultPersistence,
): Promise<boolean> {
  const saved = await persistence.load(workspaceId, roomId);
  return saved !== null && saved.byteLength > 0;
}

export function getDefaultCollabPersistence(): CollabPersistencePort {
  return defaultPersistence;
}

import { openDB, type DBSchema, type IDBPDatabase } from "idb";
import { z } from "zod";

// Device-only IndexedDB persistence for per-Document offline availability reasons
// (ADR-0069, SIGO-800). Database `sigo-document-offline-reasons` v1, store `document_offline_reasons`,
// keyed by `<workspaceId>/<documentId>` with `by_workspace` index for clean Workspace revocation and sign-out wipe.

export const DOCUMENT_OFFLINE_REASONS_DB_NAME: string = "sigo-document-offline-reasons";
export const DOCUMENT_OFFLINE_REASONS_DB_VERSION: number = 1;
export const DOCUMENT_OFFLINE_REASONS_STORE_NAME = "document_offline_reasons" as const;

export const documentOfflineDownloadStateSchema: z.ZodEnum<{
  none: "none";
  downloading: "downloading";
  complete: "complete";
}> = z.enum(["none", "downloading", "complete"]);

export type DocumentOfflineDownloadState = z.infer<typeof documentOfflineDownloadStateSchema>;

export interface DocumentOfflineReasonRecord {
  readonly cacheScope?: string | undefined;
  readonly key: string;
  readonly workspaceId: string;
  readonly documentId: string;
  readonly recentAt: number | null;
  readonly pinned: boolean;
  readonly inheritedFrom: readonly string[];
  readonly downloadState: DocumentOfflineDownloadState;
  readonly lastSyncedAt: number | null;
}

const documentOfflineReasonRecordSchema = z.object({
  cacheScope: z.string().optional(),
  key: z.string().min(1),
  workspaceId: z.string().min(1),
  documentId: z.string().min(1),
  recentAt: z.number().finite().nullable(),
  pinned: z.boolean(),
  inheritedFrom: z.array(z.string().min(1)),
  downloadState: documentOfflineDownloadStateSchema,
  lastSyncedAt: z.number().finite().nullable(),
});

interface DocumentOfflineReasonsIdbSchema extends DBSchema {
  document_offline_reasons: {
    key: string;
    value: DocumentOfflineReasonRecord;
    indexes: {
      by_workspace: string;
    };
  };
}

export interface DocumentOfflineReasonsPersistencePort {
  listWorkspace(workspaceId: string): Promise<readonly DocumentOfflineReasonRecord[]>;
  applyBatch(
    workspaceId: string,
    changes: {
      readonly put: readonly DocumentOfflineReasonRecord[];
      readonly deleteDocumentIds: readonly string[];
    },
  ): Promise<void>;
  deleteWorkspace(workspaceId: string): Promise<void>;
  clearAll(): Promise<void>;
}

export function documentOfflineReasonKey(workspaceId: string, documentId: string): string {
  return `${workspaceId}/${documentId}`;
}

async function openOfflineReasonsDb(
  dbName: string,
): Promise<IDBPDatabase<DocumentOfflineReasonsIdbSchema> | null> {
  if (Reflect.get(globalThis, "indexedDB") === undefined) return null;
  return openDB<DocumentOfflineReasonsIdbSchema>(dbName, DOCUMENT_OFFLINE_REASONS_DB_VERSION, {
    upgrade(db) {
      if (!db.objectStoreNames.contains(DOCUMENT_OFFLINE_REASONS_STORE_NAME)) {
        const store = db.createObjectStore(DOCUMENT_OFFLINE_REASONS_STORE_NAME, {
          keyPath: "key",
        });
        store.createIndex("by_workspace", "workspaceId");
      }
    },
  });
}

/** Creates an IndexedDB-backed `DocumentOfflineReasonsPersistencePort` (`document_offline_reasons`). */
export function createIndexedDbDocumentOfflineReasonsPersistence(
  dbName: string = DOCUMENT_OFFLINE_REASONS_DB_NAME,
): DocumentOfflineReasonsPersistencePort {
  return {
    async listWorkspace(workspaceId) {
      const db = await openOfflineReasonsDb(dbName);
      if (!db) return [];
      try {
        const rows: unknown[] = await db.getAllFromIndex(
          DOCUMENT_OFFLINE_REASONS_STORE_NAME,
          "by_workspace",
          workspaceId,
        );
        const valid: DocumentOfflineReasonRecord[] = [];
        const corruptKeys: string[] = [];
        for (const raw of rows) {
          const parsed = documentOfflineReasonRecordSchema.safeParse(raw);
          if (
            !parsed.success ||
            parsed.data.workspaceId !== workspaceId ||
            parsed.data.key !== documentOfflineReasonKey(workspaceId, parsed.data.documentId)
          ) {
            if (
              typeof raw === "object" &&
              raw !== null &&
              typeof Reflect.get(raw, "key") === "string"
            ) {
              corruptKeys.push(String(Reflect.get(raw, "key")));
            }
            continue;
          }
          valid.push(parsed.data);
        }
        if (corruptKeys.length > 0) {
          try {
            const tx = db.transaction(DOCUMENT_OFFLINE_REASONS_STORE_NAME, "readwrite");
            for (const key of corruptKeys) await tx.store.delete(key);
            await tx.done;
          } catch {
            // Best-effort eviction of corrupt IndexedDB offline reason rows.
          }
        }
        return valid;
      } finally {
        db.close();
      }
    },

    async applyBatch(workspaceId, changes) {
      if (changes.put.length === 0 && changes.deleteDocumentIds.length === 0) return;
      const db = await openOfflineReasonsDb(dbName);
      if (!db) return;
      try {
        const tx = db.transaction(DOCUMENT_OFFLINE_REASONS_STORE_NAME, "readwrite");
        for (const record of changes.put) {
          await tx.store.put(record);
        }
        for (const documentId of changes.deleteDocumentIds) {
          await tx.store.delete(documentOfflineReasonKey(workspaceId, documentId));
        }
        await tx.done;
      } finally {
        db.close();
      }
    },

    async deleteWorkspace(workspaceId) {
      const db = await openOfflineReasonsDb(dbName);
      if (!db) return;
      try {
        const tx = db.transaction(DOCUMENT_OFFLINE_REASONS_STORE_NAME, "readwrite");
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
      const db = await openOfflineReasonsDb(dbName);
      if (!db) return;
      try {
        await db.clear(DOCUMENT_OFFLINE_REASONS_STORE_NAME);
      } finally {
        db.close();
      }
    },
  };
}

const defaultPersistence: DocumentOfflineReasonsPersistencePort =
  createIndexedDbDocumentOfflineReasonsPersistence();

export function getDefaultDocumentOfflineReasonsPersistence(): DocumentOfflineReasonsPersistencePort {
  return defaultPersistence;
}

/** Deletes one Workspace's persisted `document_offline_reasons` entries on removal or revocation. */
export async function clearWorkspaceDocumentOfflineReasons(
  workspaceId: string,
  persistence: DocumentOfflineReasonsPersistencePort = defaultPersistence,
): Promise<void> {
  await persistence.deleteWorkspace(workspaceId);
}

/** Deletes every Workspace's persisted `document_offline_reasons` entries on Account sign-out. */
export async function clearAllDocumentOfflineReasons(
  persistence: DocumentOfflineReasonsPersistencePort = defaultPersistence,
): Promise<void> {
  await persistence.clearAll();
}

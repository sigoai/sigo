import type { WorkspaceDocumentListItem } from "../contract.ts";
import {
  documentOfflineReasonKey,
  getDefaultDocumentOfflineReasonsPersistence,
  type DocumentOfflineDownloadState,
  type DocumentOfflineReasonRecord,
  type DocumentOfflineReasonsPersistencePort,
} from "./document-offline-reasons-persistence.ts";

// Device-only offline retention rules for Documents (ADR-0069, SIGO-800):
// A Document is retained locally iff it has at least one reason (`recent`, `pinned`, or `inherited`).
// `recent` keeps the 50 most recently opened Documents OR any opened within the last 30 days.
// A Document is offline-available ONLY when retained AND `downloadState === "complete"`.

export const DOCUMENT_OFFLINE_RECENT_MAX_COUNT: number = 50;
export const DOCUMENT_OFFLINE_RECENT_MAX_AGE_MS: number = 30 * 24 * 60 * 60 * 1000;

export function hasAnyOfflineReason(record: DocumentOfflineReasonRecord): boolean {
  return record.recentAt !== null || record.pinned || record.inheritedFrom.length > 0;
}

export function isDocumentOfflineReady(record: DocumentOfflineReasonRecord | undefined): boolean {
  return record !== undefined && hasAnyOfflineReason(record) && record.downloadState === "complete";
}

export interface DocumentOfflineMutationResult {
  readonly changedRecords: readonly DocumentOfflineReasonRecord[];
  readonly evictedDocumentIds: readonly string[];
  readonly needsDownloadIds: readonly string[];
}

export interface DocumentOfflineOpenResult extends DocumentOfflineMutationResult {
  readonly record: DocumentOfflineReasonRecord;
}

export interface CreateWorkspaceDocumentOfflineReasonsStoreOptions {
  readonly cacheScope?: string;
  readonly workspaceId: string;
  readonly persistence?: DocumentOfflineReasonsPersistencePort | null | undefined;
}

export interface WorkspaceDocumentOfflineReasonsStore {
  readonly workspaceId: string;
  isHydrated(): boolean;
  hydrate(): Promise<void>;
  get(documentId: string): DocumentOfflineReasonRecord | undefined;
  list(): readonly DocumentOfflineReasonRecord[];
  isPinned(documentId: string): boolean;
  isOfflineReady(documentId: string): boolean;
  recordOpened(
    documentId: string,
    options?: {
      readonly now?: number | undefined;
      readonly pruneNow?: number | undefined;
      readonly markComplete?: boolean | undefined;
      readonly syncedAt?: number | null | undefined;
    },
  ): Promise<DocumentOfflineOpenResult>;
  setPinned(
    documentId: string,
    pinned: boolean,
    documents: readonly WorkspaceDocumentListItem[],
    options?: { readonly now?: number | undefined },
  ): Promise<DocumentOfflineMutationResult>;
  reconcileTree(
    documents: readonly WorkspaceDocumentListItem[],
    options?: { readonly now?: number | undefined },
  ): Promise<DocumentOfflineMutationResult>;
  markDownloadState(
    documentId: string,
    downloadState: DocumentOfflineDownloadState,
    options?: { readonly syncedAt?: number | null | undefined },
  ): Promise<DocumentOfflineReasonRecord | undefined>;
  clear(): Promise<void>;
}

function sameStringArray(a: readonly string[], b: readonly string[]): boolean {
  if (a.length !== b.length) return false;
  for (let i = 0; i < a.length; i += 1) {
    if (a[i] !== b[i]) return false;
  }
  return true;
}

function createRecord(
  workspaceId: string,
  documentId: string,
  fields: Omit<DocumentOfflineReasonRecord, "key" | "workspaceId" | "documentId">,
): DocumentOfflineReasonRecord {
  return {
    key: documentOfflineReasonKey(workspaceId, documentId),
    workspaceId,
    documentId,
    ...fields,
  };
}

function pruneRecentRecords(
  records: Map<string, DocumentOfflineReasonRecord>,
  now: number,
  putMap: Map<string, DocumentOfflineReasonRecord>,
  evicted: Set<string>,
): void {
  const recentEntries: DocumentOfflineReasonRecord[] = [];
  for (const record of records.values()) {
    if (record.recentAt !== null) {
      recentEntries.push(record);
    }
  }
  if (recentEntries.length <= DOCUMENT_OFFLINE_RECENT_MAX_COUNT) return;

  recentEntries.sort((a, b) => {
    const timeDiff = (b.recentAt ?? 0) - (a.recentAt ?? 0);
    if (timeDiff !== 0) return timeDiff;
    return a.documentId < b.documentId ? -1 : a.documentId > b.documentId ? 1 : 0;
  });

  const cutoff = now - DOCUMENT_OFFLINE_RECENT_MAX_AGE_MS;
  for (let i = DOCUMENT_OFFLINE_RECENT_MAX_COUNT; i < recentEntries.length; i += 1) {
    const candidate = recentEntries[i];
    if (!candidate || candidate.recentAt === null) continue;
    if (candidate.recentAt >= cutoff) continue;

    const updated: DocumentOfflineReasonRecord = {
      ...candidate,
      recentAt: null,
    };
    if (hasAnyOfflineReason(updated)) {
      records.set(updated.documentId, updated);
      putMap.set(updated.documentId, updated);
    } else {
      records.delete(updated.documentId);
      putMap.delete(updated.documentId);
      evicted.add(updated.documentId);
    }
  }
}

function recomputeInheritance(
  workspaceId: string,
  records: Map<string, DocumentOfflineReasonRecord>,
  documents: readonly WorkspaceDocumentListItem[],
  putMap: Map<string, DocumentOfflineReasonRecord>,
  evicted: Set<string>,
  needsDownload: Set<string>,
): void {
  const activeDocs = documents.filter((doc) => doc.deletedAt === null);
  const activeById = new Map(activeDocs.map((doc) => [doc.id, doc]));

  const pinnedIds = new Set<string>();
  for (const record of records.values()) {
    if (record.pinned && activeById.has(record.documentId)) {
      pinnedIds.add(record.documentId);
    }
  }

  const nextInheritedByDoc = new Map<string, string[]>();
  for (const doc of activeDocs) {
    const ancestors: string[] = [];
    const visited = new Set<string>([doc.id]);
    let current: WorkspaceDocumentListItem | undefined = doc;
    while (current?.parentId) {
      if (visited.has(current.parentId)) break;
      const parent = activeById.get(current.parentId);
      if (!parent) break;
      visited.add(parent.id);
      if (pinnedIds.has(parent.id)) {
        ancestors.unshift(parent.id);
      }
      current = parent;
    }
    if (ancestors.length > 0) {
      nextInheritedByDoc.set(doc.id, ancestors);
    }
  }

  // Update or evict existing records whose inheritedFrom changed.
  for (const record of records.values()) {
    const nextInherited = nextInheritedByDoc.get(record.documentId) ?? [];
    if (sameStringArray(record.inheritedFrom, nextInherited)) {
      if (
        (record.pinned || nextInherited.length > 0) &&
        activeById.has(record.documentId) &&
        record.downloadState !== "complete"
      ) {
        needsDownload.add(record.documentId);
      }
      continue;
    }
    const updated: DocumentOfflineReasonRecord = {
      ...record,
      inheritedFrom: nextInherited,
    };
    if (hasAnyOfflineReason(updated)) {
      records.set(updated.documentId, updated);
      putMap.set(updated.documentId, updated);
      if (nextInherited.length > 0 && updated.downloadState !== "complete") {
        needsDownload.add(updated.documentId);
      }
    } else {
      records.delete(updated.documentId);
      putMap.delete(updated.documentId);
      evicted.add(updated.documentId);
    }
  }

  // Create new records for active descendants that newly inherited a pinned ancestor.
  for (const [docId, inheritedFrom] of nextInheritedByDoc) {
    if (records.has(docId)) continue;
    const created = createRecord(workspaceId, docId, {
      recentAt: null,
      pinned: false,
      inheritedFrom,
      downloadState: "none",
      lastSyncedAt: null,
    });
    records.set(docId, created);
    putMap.set(docId, created);
    needsDownload.add(docId);
  }
}

/** Creates an in-memory + IndexedDB-backed manager for one Workspace's `document_offline_reasons`. */
export function createWorkspaceDocumentOfflineReasonsStore(
  options: CreateWorkspaceDocumentOfflineReasonsStoreOptions,
): WorkspaceDocumentOfflineReasonsStore {
  const { workspaceId } = options;
  const persistence: DocumentOfflineReasonsPersistencePort | null =
    options.persistence === null
      ? null
      : (options.persistence ?? getDefaultDocumentOfflineReasonsPersistence());

  const records = new Map<string, DocumentOfflineReasonRecord>();
  let hydrated = persistence === null;

  async function commit(
    putMap: Map<string, DocumentOfflineReasonRecord>,
    evicted: Set<string>,
    needsDownload: Set<string>,
  ): Promise<DocumentOfflineMutationResult> {
    const put = [...putMap.values()];
    const deleteDocumentIds = [...evicted];
    if (persistence && (put.length > 0 || deleteDocumentIds.length > 0)) {
      await persistence.applyBatch(workspaceId, {
        put: put.map((row) => ({ ...row, cacheScope: options.cacheScope })),
        deleteDocumentIds,
      });
    }
    return {
      changedRecords: put,
      evictedDocumentIds: deleteDocumentIds,
      needsDownloadIds: [...needsDownload],
    };
  }

  return {
    workspaceId,
    isHydrated: () => hydrated,

    async hydrate() {
      if (!persistence) {
        hydrated = true;
        return;
      }
      const loaded = await persistence.listWorkspace(workspaceId);
      for (const row of loaded) {
        if (
          row.cacheScope === options.cacheScope &&
          !records.has(row.documentId) &&
          hasAnyOfflineReason(row)
        ) {
          records.set(row.documentId, row);
        }
      }
      hydrated = true;
    },

    get: (documentId) => records.get(documentId),
    list: () => [...records.values()],
    isPinned: (documentId) => records.get(documentId)?.pinned === true,
    isOfflineReady: (documentId) => isDocumentOfflineReady(records.get(documentId)),

    async recordOpened(documentId, opts) {
      const now = opts?.now ?? Date.now();
      const pruneNow = opts?.pruneNow ?? now;
      const existing = records.get(documentId);
      const nextDownloadState: DocumentOfflineDownloadState = opts?.markComplete
        ? "complete"
        : (existing?.downloadState ?? "none");
      const nextSyncedAt =
        opts?.syncedAt !== undefined
          ? opts.syncedAt
          : opts?.markComplete
            ? (existing?.lastSyncedAt ?? now)
            : (existing?.lastSyncedAt ?? null);

      const updated = createRecord(workspaceId, documentId, {
        recentAt: now,
        pinned: existing?.pinned ?? false,
        inheritedFrom: existing?.inheritedFrom ?? [],
        downloadState: nextDownloadState,
        lastSyncedAt: nextSyncedAt,
      });

      const putMap = new Map<string, DocumentOfflineReasonRecord>([[documentId, updated]]);
      const evicted = new Set<string>();
      const needsDownload = new Set<string>();
      records.set(documentId, updated);
      pruneRecentRecords(records, pruneNow, putMap, evicted);
      if (updated.downloadState !== "complete") {
        needsDownload.add(documentId);
      }

      const mutation = await commit(putMap, evicted, needsDownload);
      return { ...mutation, record: updated };
    },

    async setPinned(documentId, pinned, documents, opts) {
      const now = opts?.now ?? Date.now();
      const putMap = new Map<string, DocumentOfflineReasonRecord>();
      const evicted = new Set<string>();
      const needsDownload = new Set<string>();
      const existing = records.get(documentId);

      if (pinned) {
        const updated = createRecord(workspaceId, documentId, {
          recentAt: existing?.recentAt ?? null,
          pinned: true,
          inheritedFrom: existing?.inheritedFrom ?? [],
          downloadState: existing?.downloadState ?? "none",
          lastSyncedAt: existing?.lastSyncedAt ?? null,
        });
        records.set(documentId, updated);
        putMap.set(documentId, updated);
        if (updated.downloadState !== "complete") {
          needsDownload.add(documentId);
        }
      } else if (existing) {
        const updated: DocumentOfflineReasonRecord = {
          ...existing,
          pinned: false,
        };
        if (hasAnyOfflineReason(updated)) {
          records.set(documentId, updated);
          putMap.set(documentId, updated);
        } else {
          records.delete(documentId);
          evicted.add(documentId);
        }
      }

      recomputeInheritance(workspaceId, records, documents, putMap, evicted, needsDownload);
      pruneRecentRecords(records, now, putMap, evicted);
      return commit(putMap, evicted, needsDownload);
    },

    async reconcileTree(documents, opts) {
      const now = opts?.now ?? Date.now();
      const putMap = new Map<string, DocumentOfflineReasonRecord>();
      const evicted = new Set<string>();
      const needsDownload = new Set<string>();

      recomputeInheritance(workspaceId, records, documents, putMap, evicted, needsDownload);
      pruneRecentRecords(records, now, putMap, evicted);
      return commit(putMap, evicted, needsDownload);
    },

    async markDownloadState(documentId, downloadState, opts) {
      const existing = records.get(documentId);
      if (!existing) return undefined;
      // Never downgrade an already completely downloaded Document back to `"downloading"` or `"none"`
      // during a background reconnect refresh so an interrupted refresh never hides a valid offline copy.
      const effectiveState: DocumentOfflineDownloadState =
        existing.downloadState === "complete" && downloadState !== "complete"
          ? "complete"
          : downloadState;
      const nextSyncedAt =
        opts?.syncedAt !== undefined
          ? opts.syncedAt
          : effectiveState === "complete"
            ? (existing.lastSyncedAt ?? Date.now())
            : existing.lastSyncedAt;

      if (effectiveState === existing.downloadState && nextSyncedAt === existing.lastSyncedAt) {
        return existing;
      }

      const updated: DocumentOfflineReasonRecord = {
        ...existing,
        downloadState: effectiveState,
        lastSyncedAt: nextSyncedAt,
      };
      records.set(documentId, updated);
      if (persistence) {
        await persistence.applyBatch(workspaceId, {
          put: [{ ...updated, cacheScope: options.cacheScope }],
          deleteDocumentIds: [],
        });
      }
      return updated;
    },

    async clear() {
      records.clear();
      if (persistence) {
        await persistence.deleteWorkspace(workspaceId);
      }
    },
  };
}

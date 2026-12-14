import type { WorkspaceDocumentListItem } from "@sigo/documents/contract";
import { useEffect, useEffectEvent, useRef } from "react";

import {
  abortWorkspaceOfflineDownloads,
  ensureDocumentOfflineReasonsHydrated,
  getDocumentOfflineRecord,
  isDocumentAvailableOfflineReady,
  isDocumentPinnedOffline,
  isWorkspaceDocumentOfflineHydrated,
  markDocumentOfflineDownloadComplete,
  reconcileWorkspaceDocumentOfflineTree,
  recordDocumentOpenedOffline,
  syncRetainedWorkspaceDocuments,
  toggleDocumentAvailableOffline,
  useDocumentOfflineVersion,
} from "./document-offline-manager.ts";

// React hook coordinating `document_offline_reasons` hydration, tree move inheritance reconciliation,
// offline download cancellation, and incremental state-vector reconnect sync for `WorkspaceDocumentsView`.

export interface UseDocumentOfflineOptions {
  readonly workspaceId: string;
  readonly serviceOrigin: string;
  readonly allDocuments: readonly WorkspaceDocumentListItem[];
  readonly activeDocuments: readonly WorkspaceDocumentListItem[];
  readonly selectedDocumentId: string | undefined;
  readonly isOffline: boolean;
  readonly syncStatus: string;
  readonly workspacePendingCount: number;
  readonly getAuthToken: () => Promise<string>;
}

export interface UseDocumentOfflineResult {
  readonly isHydrated: boolean;
  readonly isPinned: (documentId: string) => boolean;
  readonly isOfflineReady: (documentId: string) => boolean;
  readonly isDownloading: (documentId: string) => boolean;
  readonly togglePinned: (document: WorkspaceDocumentListItem) => void;
  readonly recordCreated: (documentId: string) => void;
  readonly recordOpened: (documentId: string, alreadyComplete: boolean) => void;
  readonly markSyncedComplete: (documentId: string) => void;
}

export function useDocumentOffline({
  workspaceId,
  serviceOrigin,
  allDocuments,
  activeDocuments,
  selectedDocumentId,
  isOffline,
  syncStatus,
  workspacePendingCount,
  getAuthToken,
}: UseDocumentOfflineOptions): UseDocumentOfflineResult {
  // Subscribe to offline store changes so tree filtering and row menu switches re-render reactively.
  useDocumentOfflineVersion();

  const wasOfflineRef = useRef(isOffline);
  const needsReconnectSyncRef = useRef(false);
  const getTokenStable = useEffectEvent(() => getAuthToken());
  const latestAllDocumentsRef = useRef(allDocuments);
  const latestSelectedIdRef = useRef(selectedDocumentId);

  useEffect(() => {
    latestAllDocumentsRef.current = allDocuments;
    latestSelectedIdRef.current = selectedDocumentId;
  });

  // Hydrate `document_offline_reasons` for this Workspace immediately.
  useEffect(() => {
    void ensureDocumentOfflineReasonsHydrated(workspaceId);
  }, [workspaceId]);

  // Cancel any in-flight downloads when going offline so partial fetches never commit offline-ready.
  useEffect(() => {
    if (isOffline) {
      wasOfflineRef.current = true;
      needsReconnectSyncRef.current = true;
      abortWorkspaceOfflineDownloads(workspaceId);
    }
  }, [isOffline, workspaceId]);

  // Recompute `inherited` reasons whenever active Documents or parent relationships change.
  const treeSignature = activeDocuments.map((doc) => `${doc.id}:${doc.parentId ?? ""}`).join("|");
  useEffect(() => {
    if (activeDocuments.length === 0) return;
    void reconcileWorkspaceDocumentOfflineTree({
      workspaceId,
      documents: latestAllDocumentsRef.current,
      serviceOrigin,
      isOffline,
      getToken: () => getTokenStable(),
    });
  }, [activeDocuments.length, isOffline, serviceOrigin, treeSignature, workspaceId]);

  // Reconnect incremental state-vector sync once back online and Workspace outbox mutations have flushed.
  useEffect(() => {
    if (isOffline || !serviceOrigin || syncStatus !== "synced" || workspacePendingCount > 0) {
      return;
    }
    const shouldSync = needsReconnectSyncRef.current || wasOfflineRef.current;
    if (!shouldSync) return;
    wasOfflineRef.current = false;
    needsReconnectSyncRef.current = false;

    const controller = new AbortController();
    const exclude = new Set<string>();
    if (latestSelectedIdRef.current) {
      exclude.add(latestSelectedIdRef.current);
    }
    void syncRetainedWorkspaceDocuments({
      workspaceId,
      documents: latestAllDocumentsRef.current,
      serviceOrigin,
      getToken: () => getTokenStable(),
      excludeDocumentIds: exclude,
      signal: controller.signal,
    });
    return () => {
      controller.abort();
    };
  }, [isOffline, serviceOrigin, syncStatus, workspaceId, workspacePendingCount]);

  return {
    isHydrated: isWorkspaceDocumentOfflineHydrated(workspaceId),
    isPinned: (documentId) => isDocumentPinnedOffline(workspaceId, documentId),
    isOfflineReady: (documentId) => isDocumentAvailableOfflineReady(workspaceId, documentId),
    isDownloading: (documentId) =>
      getDocumentOfflineRecord(workspaceId, documentId)?.downloadState === "downloading",
    togglePinned: (document) => {
      void toggleDocumentAvailableOffline({
        workspaceId,
        documentId: document.id,
        documents: allDocuments,
        serviceOrigin,
        isOffline,
        getToken: () => getTokenStable(),
      });
    },
    recordCreated: (documentId) => {
      void recordDocumentOpenedOffline(workspaceId, documentId, {
        markComplete: true,
        syncedAt: null,
      });
    },
    recordOpened: (documentId, alreadyComplete) => {
      void recordDocumentOpenedOffline(workspaceId, documentId, {
        markComplete: alreadyComplete,
      });
    },
    markSyncedComplete: (documentId) => {
      void markDocumentOfflineDownloadComplete(workspaceId, documentId);
    },
  };
}

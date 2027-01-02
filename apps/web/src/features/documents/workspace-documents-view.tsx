import { moveDocumentOptimistically, setDocumentIconOptimistically } from "@sigo/documents/client";
import {
  documentLinkReference,
  findLinkedDocument,
  type MoveDocumentInput,
  type WorkspaceDocumentListItem,
} from "@sigo/documents/contract";
import { useWorkspaceDocuments } from "@sigo/documents/headless";
import { use, useEffect, useEffectEvent, useRef, useState } from "react";

import { TabInFrontContext } from "../desktop-host/page-on-screen.ts";
import {
  useWorkspaceSyncProblem,
  WorkspaceSyncProblem,
  TaskUndoToast,
  useOptionalWorkspaceTasksSession,
  useWorkspaceTasksSession,
} from "../tasks/index.ts";
import { DocumentBacklinks } from "./document-backlinks.tsx";
import { useUnreadDocuments } from "./document-comment-navigation.ts";
import {
  clearDocumentAutoFocusTitle,
  shouldAutoFocusDocumentTitle,
} from "./document-create-tracker.ts";
import { DocumentEditor } from "./document-editor.tsx";
import { DocumentEmptyState } from "./document-empty-state.tsx";
import {
  DocumentNotFoundState,
  DocumentOfflineUnavailable,
  formatOfflineTreeNote,
} from "./document-offline-unavailable.tsx";
import { buildDocumentTrashItems } from "./document-trash-model.ts";
import { DocumentTrashView } from "./document-trash-view.tsx";
import { activeDocuments, buildDocumentTree, documentAncestorIds } from "./document-tree-model.ts";
import { readExpandedDocumentIds, writeExpandedDocumentIds } from "./document-tree-storage.ts";
import { DocumentsLayout } from "./document-tree.tsx";
import { useDocumentLocation } from "./use-document-location.ts";
import { useDocumentOffline } from "./use-document-offline.ts";
import {
  WorkspaceDocumentDialogs,
  WorkspaceNewDocumentButton,
  copyWorkspaceDocumentLink,
  createWorkspaceDocumentEntry,
  deleteWorkspaceDocumentWithUndo,
  deriveSelectedDocumentViewState,
  restoreWorkspaceDocumentWithNotice,
} from "./workspace-document-actions.tsx";

export { WorkspaceNewDocumentButton };

// Workspace `Documents` tab (Decision 0077, ADR-0069):
// Two-column card with left Document tree (240px) and right collaborative editor / empty state / Trash.

export interface WorkspaceDocumentsViewProps {
  readonly selectedReference?: string | undefined;
  readonly onOpenDocument: (document: WorkspaceDocumentListItem) => void;
  readonly onCanonicalizeDocument: (
    workspaceId: string,
    document: WorkspaceDocumentListItem,
  ) => void;
  readonly isDocumentAvailableOffline?:
    | ((document: WorkspaceDocumentListItem) => boolean)
    | undefined;
  readonly onToggleDocumentAvailableOffline?:
    | ((document: WorkspaceDocumentListItem) => void)
    | undefined;
  readonly onDeleteDocument?: ((document: WorkspaceDocumentListItem) => void) | undefined;
}

export function WorkspaceDocumentsView(props: WorkspaceDocumentsViewProps) {
  const ctx = useOptionalWorkspaceTasksSession();
  if (!ctx) return null;
  return <WorkspaceDocumentsLoaded {...props} />;
}

function WorkspaceDocumentsLoaded({
  selectedReference,
  onOpenDocument,
  onCanonicalizeDocument,
  isDocumentAvailableOffline,
  onToggleDocumentAvailableOffline,
  onDeleteDocument,
}: WorkspaceDocumentsViewProps) {
  const {
    workspace,
    serviceOrigin,
    session,
    members,
    currentAccountId,
    role,
    canMutate,
    syncStatus,
    isOffline,
    isDesktop,
    toastNotice,
    undoLast,
    recordWorkspaceUndo,
    showInfoToast,
    dismissToast,
    getAuthToken,
    setCollabRoomActive,
    setCollabPendingCount,
  } = useWorkspaceTasksSession();
  const syncProblem = useWorkspaceSyncProblem();
  const unread = useUnreadDocuments(session);
  const documentsQuery = useWorkspaceDocuments(session);
  const allDocuments = documentsQuery.items;
  const active = activeDocuments(allDocuments);

  // Look up across ALL synced Documents (including soft-deleted) so an open Document or its child
  // transitions smoothly to read-only when deleted and resumes editing on Undo/Restore without reload.
  const linkedDocumentAny = selectedReference
    ? findLinkedDocument(allDocuments, selectedReference)
    : undefined;
  useDocumentLocation(workspace, linkedDocumentAny);
  const linkedDocument =
    linkedDocumentAny && linkedDocumentAny.deletedAt === null ? linkedDocumentAny : undefined;

  const [expandedIds, setExpandedIds] = useState<ReadonlySet<string>>(() =>
    readExpandedDocumentIds(serviceOrigin, workspace.id),
  );
  const [trackedExpandedForId, setTrackedExpandedForId] = useState<string | undefined>(undefined);
  const [trackedSelectedReference, setTrackedSelectedReference] = useState(selectedReference);
  const [trashOpen, setTrashOpen] = useState(false);
  const [justCreatedId, setJustCreatedId] = useState<string | null>(() =>
    linkedDocument && shouldAutoFocusDocumentTitle(linkedDocument.id) ? linkedDocument.id : null,
  );
  const [clockNow, setClockNow] = useState(() => Date.now());
  const [focusTitleRequest, setFocusTitleRequest] = useState<{
    readonly documentId: string;
    readonly nonce: number;
  } | null>(null);
  const [moveDialogDocId, setMoveDialogDocId] = useState<string | null>(null);
  const [iconDialogDocId, setIconDialogDocId] = useState<string | null>(null);
  const hasMountedExpandedRef = useRef(false);

  useEffect(() => {
    if (!hasMountedExpandedRef.current) {
      hasMountedExpandedRef.current = true;
      return;
    }
    writeExpandedDocumentIds(serviceOrigin, workspace.id, expandedIds);
  }, [expandedIds, serviceOrigin, workspace.id]);

  useEffect(() => {
    const timer = setInterval(() => setClockNow(Date.now()), 60_000);
    return () => clearInterval(timer);
  }, []);

  if (selectedReference !== trackedSelectedReference) {
    setTrackedSelectedReference(selectedReference);
    if (selectedReference) {
      setTrashOpen(false);
    }
    if (linkedDocument && shouldAutoFocusDocumentTitle(linkedDocument.id)) {
      setJustCreatedId(linkedDocument.id);
    } else if (justCreatedId && linkedDocument?.id !== justCreatedId) {
      setJustCreatedId(null);
    }
  }

  useEffect(() => {
    if (justCreatedId) {
      clearDocumentAutoFocusTitle(justCreatedId);
    }
  }, [justCreatedId]);

  const offline = useDocumentOffline({
    workspaceId: workspace.id,
    serviceOrigin,
    allDocuments,
    activeDocuments: active,
    selectedDocumentId: linkedDocument?.id,
    isOffline,
    syncStatus,
    workspacePendingCount: session.getPendingCount(),
    getAuthToken,
  });

  const visibleDocuments = isOffline
    ? active.filter((doc) => offline.isOfflineReady(doc.id))
    : active;

  const selectedId = trashOpen ? undefined : (linkedDocument?.id ?? undefined);
  if (selectedId && selectedId !== trackedExpandedForId) {
    const ancestors = documentAncestorIds(visibleDocuments, selectedId);
    setTrackedExpandedForId(selectedId);
    if (ancestors.length > 0 && !ancestors.every((id) => expandedIds.has(id))) {
      const next = new Set(expandedIds);
      for (const id of ancestors) next.add(id);
      setExpandedIds(next);
    }
  }

  const treeNodes = buildDocumentTree(visibleDocuments, expandedIds);
  const fallbackDocument = treeNodes[0]?.document;
  const selectedDocument = trashOpen ? undefined : (linkedDocumentAny ?? fallbackDocument);

  const canonicalize = useEffectEvent(
    (workspaceId: string, document: WorkspaceDocumentListItem) => {
      onCanonicalizeDocument(workspaceId, document);
    },
  );

  // The address of the window is the one of the tab in front.
  const inFront = use(TabInFrontContext);

  // Replace a stale slug or UUID with the current Document reference.
  useEffect(() => {
    if (!inFront || !selectedReference || !linkedDocument) return;
    const canonical = documentLinkReference(linkedDocument);
    if (selectedReference !== canonical) {
      canonicalize(workspace.id, linkedDocument);
    }
  }, [inFront, linkedDocument, selectedReference, workspace.id]);

  const memberSelf = members.find((member) => member.you || member.accountId === currentAccountId);
  const currentUser = {
    accountId: currentAccountId,
    name: memberSelf?.name ?? "Member",
  };

  function createDocument(parent?: WorkspaceDocumentListItem) {
    if (!canMutate) return;
    const { id, document: created } = createWorkspaceDocumentEntry({
      workspaceId: workspace.id,
      session,
      accountId: currentAccountId,
      ...(parent && { parentId: parent.id }),
    });
    setTrashOpen(false);
    setJustCreatedId(id);
    if (parent) setExpandedIds((prev) => new Set(prev).add(parent.id));
    if (created) onOpenDocument(created);
  }

  function handleRestoreDocument(document: WorkspaceDocumentListItem) {
    if (canMutate) restoreWorkspaceDocumentWithNotice(session, document.id, showInfoToast);
  }

  function handleDeleteDocument(document: WorkspaceDocumentListItem) {
    if (!canMutate) return;
    deleteWorkspaceDocumentWithUndo({
      session,
      document,
      accountId: currentAccountId,
      memberName: memberSelf?.name ?? null,
      recordWorkspaceUndo,
      showInfoToast,
    });
  }

  function handleSelectDocument(document: WorkspaceDocumentListItem) {
    setTrashOpen(false);
    setJustCreatedId(null);
    onOpenDocument(document);
  }

  function handleToggleExpand(documentId: string) {
    setExpandedIds((prev) => {
      const next = new Set(prev);
      if (next.has(documentId)) next.delete(documentId);
      else next.add(documentId);
      return next;
    });
  }

  function handleMoveDocument(input: MoveDocumentInput) {
    if (!canMutate) return;
    if (input.parentId !== null) setExpandedIds((prev) => new Set(prev).add(input.parentId!));
    // Rejection rollback and user toast are handled centrally by `session.onMutationRejected`.
    void moveDocumentOptimistically(session, input).catch(() => undefined);
  }

  function handleRenameDocument(document: WorkspaceDocumentListItem) {
    if (!canMutate) return;
    setTrashOpen(false);
    setJustCreatedId(null);
    onOpenDocument(document);
    setFocusTitleRequest((prev) => ({
      documentId: document.id,
      nonce: (prev?.nonce ?? 0) + 1,
    }));
  }

  async function handleCopyDocumentLink(document: WorkspaceDocumentListItem): Promise<void> {
    const notice = await copyWorkspaceDocumentLink({
      address: workspace.address,
      serviceOrigin,
      document,
      clipboard: undefined,
    });
    showInfoToast(notice);
  }

  function handleSetIcon(documentId: string, icon: string | null) {
    if (!canMutate) return;
    void setDocumentIconOptimistically(session, { id: documentId, icon }).catch(() => undefined);
  }

  const moveDialogDocument = moveDialogDocId
    ? (active.find((doc) => doc.id === moveDialogDocId) ?? null)
    : null;
  const iconDialogDocument = iconDialogDocId
    ? (active.find((doc) => doc.id === iconDialogDocId) ?? null)
    : null;

  const trashItems = buildDocumentTrashItems(allDocuments, {
    currentAccountId,
    role,
    now: clockNow,
  });

  const view = deriveSelectedDocumentViewState({
    allDocuments,
    selectedDocument,
    activeCount: active.length,
    visibleCount: visibleDocuments.length,
    trashOpen,
    isOffline,
    isOfflineReady: offline.isOfflineReady,
    canMutate,
    currentAccountId,
    role,
    now: clockNow,
  });
  const resolveAvailableOffline =
    isDocumentAvailableOffline ?? ((doc: WorkspaceDocumentListItem) => offline.isPinned(doc.id));
  const resolveToggleAvailableOffline =
    onToggleDocumentAvailableOffline ??
    ((doc: WorkspaceDocumentListItem) => offline.togglePinned(doc));
  const offlineNote = formatOfflineTreeNote(isOffline, isDesktop);

  return (
    <DocumentsLayout
      documentId={
        view.isSelectedOfflineUnavailable || (selectedReference && !linkedDocumentAny)
          ? undefined
          : selectedDocument?.id
      }
      unread={unread}
      nodes={treeNodes}
      activeDocuments={visibleDocuments}
      selectedDocumentId={selectedDocument && !view.isSelectedDeleted ? selectedDocument.id : null}
      trashOpen={trashOpen}
      canMutate={canMutate}
      offlineNote={offlineNote}
      onSelectDocument={handleSelectDocument}
      onToggleExpand={handleToggleExpand}
      onCreateRoot={() => createDocument()}
      onAddChild={(parent) => createDocument(parent)}
      onMoveDocument={handleMoveDocument}
      onRenameDocument={handleRenameDocument}
      onOpenMoveDialog={(doc) => setMoveDialogDocId(doc.id)}
      onCopyDocumentLink={(doc) => void handleCopyDocumentLink(doc)}
      onOpenIconDialog={(doc) => setIconDialogDocId(doc.id)}
      isDocumentAvailableOffline={resolveAvailableOffline}
      onToggleDocumentAvailableOffline={resolveToggleAvailableOffline}
      onDeleteDocument={onDeleteDocument ?? handleDeleteDocument}
      onToggleTrash={() => setTrashOpen((open) => !open)}
    >
      {trashOpen ? (
        <DocumentTrashView
          items={trashItems}
          currentAccountId={currentAccountId}
          role={role}
          members={members}
          now={clockNow}
          onRestore={handleRestoreDocument}
        />
      ) : view.isEmpty && syncProblem ? (
        <WorkspaceSyncProblem kind={syncProblem} />
      ) : view.isEmpty ? (
        <section aria-label="No Document open" className="flex min-w-0 flex-1 flex-col">
          <DocumentEmptyState canMutate={canMutate} onCreateDocument={() => createDocument()} />
        </section>
      ) : selectedReference && !linkedDocumentAny && documentsQuery.isReady ? (
        <DocumentNotFoundState workspaceName={workspace.name} />
      ) : view.isSelectedOfflineUnavailable && selectedDocument ? (
        <DocumentOfflineUnavailable
          isDesktop={isDesktop}
          interrupted={offline.isDownloading(selectedDocument.id)}
        />
      ) : view.hasNoOfflineDocuments && !selectedDocument ? (
        <DocumentOfflineUnavailable isDesktop={isDesktop} interrupted={false} noOfflineDocuments />
      ) : selectedDocument ? (
        <DocumentEditor
          workspaceId={workspace.id}
          serviceOrigin={serviceOrigin}
          syncSession={session}
          document={selectedDocument}
          breadcrumb={view.breadcrumb}
          members={members}
          currentUser={currentUser}
          isOffline={isOffline}
          isDesktop={isDesktop}
          readOnly={!canMutate || view.isSelectedDeleted}
          autoFocusTitle={
            justCreatedId === selectedDocument.id ||
            shouldAutoFocusDocumentTitle(selectedDocument.id)
          }
          focusTitleNonce={
            focusTitleRequest?.documentId === selectedDocument.id
              ? focusTitleRequest.nonce
              : undefined
          }
          onOpenIconPicker={
            canMutate && !view.isSelectedDeleted
              ? () => setIconDialogDocId(selectedDocument.id)
              : undefined
          }
          getToken={getAuthToken}
          onSelectDocument={handleSelectDocument}
          onActiveRoomChange={setCollabRoomActive}
          deleteRootDocument={view.deleteRootDocument}
          canRestoreDeleted={view.canRestoreSelected}
          onRestoreDeleted={handleRestoreDocument}
          onPendingChangesChange={setCollabPendingCount}
          afterBodySlot={
            !view.isSelectedDeleted ? (
              <DocumentBacklinks documentId={selectedDocument.id} />
            ) : undefined
          }
        />
      ) : (
        <section aria-label="Document editor" className="flex min-w-0 flex-1 flex-col" />
      )}

      <WorkspaceDocumentDialogs
        activeDocuments={active}
        moveDialogDocument={moveDialogDocument}
        iconDialogDocument={iconDialogDocument}
        onMoveDocument={handleMoveDocument}
        onCloseMoveDialog={() => setMoveDialogDocId(null)}
        onSetIcon={handleSetIcon}
        onCloseIconDialog={() => setIconDialogDocId(null)}
      />
      {toastNotice && (
        <TaskUndoToast notice={toastNotice} onUndo={undoLast} onDismiss={dismissToast} />
      )}
    </DocumentsLayout>
  );
}

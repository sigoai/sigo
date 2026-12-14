import {
  createDocumentOptimistically,
  deleteDocumentOptimistically,
  documentsCollectionDescriptor,
  moveDocumentOptimistically,
  restoreDocumentOptimistically,
  setDocumentIconOptimistically,
} from "@sigo/documents/client";
import {
  canRestoreDocument,
  createDocumentId,
  documentLinkReference,
  findLinkedDocument,
  type MoveDocumentInput,
  type WorkspaceDocumentListItem,
} from "@sigo/documents/contract";
import { useWorkspaceDocuments } from "@sigo/documents/headless";
import { useEffect, useEffectEvent, useState } from "react";

import { useDesktopBridge } from "../desktop/use-desktop-bridge.ts";
import {
  TaskUndoToast,
  useOptionalWorkspaceTasksSession,
  useWorkspaceTasksSession,
} from "../tasks/index.ts";
import { DocumentBacklinks } from "./document-backlinks.tsx";
import { trackPendingDocumentCreate } from "./document-create-tracker.ts";
import { DocumentEditor } from "./document-editor.tsx";
import { DocumentEmptyState } from "./document-empty-state.tsx";
import {
  buildDocumentTrashItems,
  formatDeleteUndoToastMessage,
  formatRestoreTopLevelNotice,
} from "./document-trash-model.ts";
import { DocumentTrashView } from "./document-trash-view.tsx";
import {
  activeDocuments,
  buildDocumentTree,
  documentAncestorIds,
  documentBreadcrumb,
} from "./document-tree-model.ts";
import { readExpandedDocumentIds, writeExpandedDocumentIds } from "./document-tree-storage.ts";
import { DocumentTree } from "./document-tree.tsx";
import {
  WorkspaceDocumentDialogs,
  WorkspaceNewDocumentButton,
  copyWorkspaceDocumentLink,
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
  const bridge = useDesktopBridge();
  const documentsQuery = useWorkspaceDocuments(session);
  const allDocuments = documentsQuery.items;
  const active = activeDocuments(allDocuments);

  const [expandedIds, setExpandedIds] = useState<ReadonlySet<string>>(() =>
    readExpandedDocumentIds(serviceOrigin, workspace.id),
  );
  const [trackedExpandedForId, setTrackedExpandedForId] = useState<string | undefined>(undefined);
  const [trashOpen, setTrashOpen] = useState(false);
  const [justCreatedId, setJustCreatedId] = useState<string | null>(null);
  const [clockNow, setClockNow] = useState(() => Date.now());
  const [focusTitleRequest, setFocusTitleRequest] = useState<{
    readonly documentId: string;
    readonly nonce: number;
  } | null>(null);
  const [moveDialogDocId, setMoveDialogDocId] = useState<string | null>(null);
  const [iconDialogDocId, setIconDialogDocId] = useState<string | null>(null);

  function updateExpandedIds(updater: (prev: ReadonlySet<string>) => Set<string>): void {
    setExpandedIds((prev) => {
      const next = updater(prev);
      writeExpandedDocumentIds(serviceOrigin, workspace.id, next);
      return next;
    });
  }

  useEffect(() => {
    const timer = setInterval(() => setClockNow(Date.now()), 60_000);
    return () => clearInterval(timer);
  }, []);

  // Look up across ALL synced Documents (including soft-deleted) so an open Document or its child
  // transitions smoothly to read-only when deleted and resumes editing on Undo/Restore without reload.
  const linkedDocumentAny = selectedReference
    ? findLinkedDocument(allDocuments, selectedReference)
    : undefined;
  const linkedDocument =
    linkedDocumentAny && linkedDocumentAny.deletedAt === null ? linkedDocumentAny : undefined;

  const selectedId = trashOpen ? undefined : (linkedDocument?.id ?? undefined);
  if (selectedId && selectedId !== trackedExpandedForId) {
    const ancestors = documentAncestorIds(active, selectedId);
    setTrackedExpandedForId(selectedId);
    if (ancestors.length > 0 && !ancestors.every((id) => expandedIds.has(id))) {
      const next = new Set(expandedIds);
      for (const id of ancestors) next.add(id);
      setExpandedIds(next);
      writeExpandedDocumentIds(serviceOrigin, workspace.id, next);
    }
  }

  const treeNodes = buildDocumentTree(active, expandedIds);
  const fallbackDocument = treeNodes[0]?.document;
  const selectedDocument = trashOpen ? undefined : (linkedDocumentAny ?? fallbackDocument);

  const canonicalize = useEffectEvent(
    (workspaceId: string, document: WorkspaceDocumentListItem) => {
      onCanonicalizeDocument(workspaceId, document);
    },
  );

  // Auto-rewrite URL slug (`?document=<slug>-<shortId>`) when a linked Document is renamed or opened by UUID.
  useEffect(() => {
    if (!selectedReference || !linkedDocument) return;
    const canonical = documentLinkReference(linkedDocument);
    if (selectedReference !== canonical) {
      canonicalize(workspace.id, linkedDocument);
    }
  }, [linkedDocument, selectedReference, workspace.id]);

  const memberSelf = members.find((member) => member.you || member.accountId === currentAccountId);
  const currentUser = {
    accountId: currentAccountId,
    name: memberSelf?.name ?? "Member",
  };

  function createDocument(parent?: WorkspaceDocumentListItem) {
    if (!canMutate) return;
    const id = createDocumentId();
    const mutation = createDocumentOptimistically(
      session,
      {
        id,
        title: "",
        ...(parent && { parentId: parent.id }),
      },
      currentAccountId,
    );
    trackPendingDocumentCreate(id, mutation);
    setTrashOpen(false);
    setJustCreatedId(id);
    if (parent) {
      updateExpandedIds((prev) => {
        const next = new Set(prev);
        next.add(parent.id);
        return next;
      });
    }
    const created = session.getCollection(documentsCollectionDescriptor).get(id);
    if (created) onOpenDocument(created);
  }

  function handleRestoreDocument(document: WorkspaceDocumentListItem) {
    if (!canMutate) return;
    const handle = restoreDocumentOptimistically(session, document.id);
    if (!handle) return;
    void handle.confirmed
      .then((result) => {
        if (result.movedToTopLevel) {
          showInfoToast(
            formatRestoreTopLevelNotice(result.document.title, result.formerParentTitle),
          );
        }
      })
      .catch(() => undefined);
  }

  function handleDeleteDocument(document: WorkspaceDocumentListItem) {
    if (!canMutate) return;
    const handle = deleteDocumentOptimistically(session, document.id, {
      accountId: currentAccountId,
      name: memberSelf?.name ?? null,
    });
    if (!handle) return;
    void handle.confirmed.catch(() => undefined);
    const label = formatDeleteUndoToastMessage(document.title, handle.nestedCount);
    recordWorkspaceUndo(handle.mutationId, label, () => {
      handleRestoreDocument(handle.document);
    });
  }

  function handleSelectDocument(document: WorkspaceDocumentListItem) {
    setTrashOpen(false);
    setJustCreatedId(null);
    onOpenDocument(document);
  }

  function handleToggleExpand(documentId: string) {
    updateExpandedIds((prev) => {
      const next = new Set(prev);
      if (next.has(documentId)) next.delete(documentId);
      else next.add(documentId);
      return next;
    });
  }

  function handleMoveDocument(input: MoveDocumentInput) {
    if (!canMutate) return;
    if (input.parentId !== null) {
      updateExpandedIds((prev) => {
        if (prev.has(input.parentId!)) return new Set(prev);
        const next = new Set(prev);
        next.add(input.parentId!);
        return next;
      });
    }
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
      workspaceId: workspace.id,
      serviceOrigin,
      document,
      clipboard: bridge?.clipboard,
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

  const isSelectedDeleted = selectedDocument !== undefined && selectedDocument.deletedAt !== null;
  const deleteRootDocument =
    isSelectedDeleted && selectedDocument.deleteRootId
      ? allDocuments.find((doc) => doc.id === selectedDocument.deleteRootId)
      : undefined;
  const restoreCandidate = deleteRootDocument ?? selectedDocument;
  const canRestoreSelected =
    isSelectedDeleted &&
    restoreCandidate !== undefined &&
    canMutate &&
    canRestoreDocument({
      document: restoreCandidate,
      accountId: currentAccountId,
      role,
      now: clockNow,
    });

  const isEmpty = active.length === 0 && !trashOpen && !isSelectedDeleted;
  const breadcrumb = selectedDocument
    ? documentBreadcrumb(allDocuments, selectedDocument.id, {
        includeDeleted: isSelectedDeleted,
      })
    : [];

  const offlineNote = isOffline
    ? isDesktop
      ? "Offline. Showing the Documents kept on this computer."
      : "Offline. Showing the Documents kept in this browser."
    : null;

  return (
    <div data-slot="workspace-documents-view" className="relative flex min-h-0 flex-1">
      <DocumentTree
        nodes={treeNodes}
        activeDocuments={active}
        selectedDocumentId={selectedDocument && !isSelectedDeleted ? selectedDocument.id : null}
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
        isDocumentAvailableOffline={isDocumentAvailableOffline}
        onToggleDocumentAvailableOffline={onToggleDocumentAvailableOffline}
        onDeleteDocument={onDeleteDocument ?? handleDeleteDocument}
        onToggleTrash={() => setTrashOpen((open) => !open)}
      />

      {trashOpen ? (
        <DocumentTrashView
          items={trashItems}
          currentAccountId={currentAccountId}
          role={role}
          members={members}
          now={clockNow}
          onRestore={handleRestoreDocument}
        />
      ) : isEmpty ? (
        <section aria-label="No Document open" className="flex min-w-0 flex-1 flex-col">
          <DocumentEmptyState
            workspaceName={workspace.name}
            canMutate={canMutate}
            onCreateDocument={() => createDocument()}
          />
        </section>
      ) : selectedReference && !linkedDocumentAny && documentsQuery.isReady ? (
        <section aria-label="Document not found" className="flex min-w-0 flex-1 flex-col">
          <div className="flex min-h-0 flex-1 flex-col items-center justify-center gap-3 px-10 pb-24 text-center">
            <h2 className="m-0 text-title font-semibold text-fg">Document not found</h2>
            <p className="m-0 max-w-90 text-body text-fg-muted">
              This Document does not exist in {workspace.name} or has been removed.
            </p>
          </div>
        </section>
      ) : selectedDocument ? (
        <DocumentEditor
          workspaceId={workspace.id}
          serviceOrigin={serviceOrigin}
          syncSession={session}
          document={selectedDocument}
          breadcrumb={breadcrumb}
          members={members}
          currentUser={currentUser}
          isOffline={isOffline}
          isDesktop={isDesktop}
          readOnly={!canMutate || isSelectedDeleted}
          autoFocusTitle={justCreatedId === selectedDocument.id}
          focusTitleNonce={
            focusTitleRequest?.documentId === selectedDocument.id
              ? focusTitleRequest.nonce
              : undefined
          }
          onOpenIconPicker={
            canMutate && !isSelectedDeleted
              ? () => setIconDialogDocId(selectedDocument.id)
              : undefined
          }
          getToken={getAuthToken}
          onSelectDocument={handleSelectDocument}
          onActiveRoomChange={setCollabRoomActive}
          deleteRootDocument={deleteRootDocument}
          canRestoreDeleted={canRestoreSelected}
          onRestoreDeleted={handleRestoreDocument}
          onPendingChangesChange={setCollabPendingCount}
          afterBodySlot={
            !isSelectedDeleted ? <DocumentBacklinks documentId={selectedDocument.id} /> : undefined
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
    </div>
  );
}

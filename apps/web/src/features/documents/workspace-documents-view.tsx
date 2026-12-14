import {
  createDocumentOptimistically,
  deleteDocumentOptimistically,
  documentsCollectionDescriptor,
  restoreDocumentOptimistically,
} from "@sigo/documents/client";
import {
  canRestoreDocument,
  createDocumentId,
  documentLinkReference,
  findLinkedDocument,
  type WorkspaceDocumentListItem,
} from "@sigo/documents/contract";
import { useWorkspaceDocuments } from "@sigo/documents/headless";
import { Plus } from "lucide-react";
import { useEffect, useEffectEvent, useState } from "react";

import {
  TaskUndoToast,
  useOptionalWorkspaceTasksSession,
  useWorkspaceTasksSession,
} from "../tasks/index.ts";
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
import { DocumentTree } from "./document-tree.tsx";

// Workspace `Documents` tab (Decision 0077, ADR-0069):
// Two-column card with left Document tree (240px) and right collaborative editor / empty state / Trash.

export interface WorkspaceDocumentsViewProps {
  readonly selectedReference?: string | undefined;
  readonly onOpenDocument: (document: WorkspaceDocumentListItem) => void;
  readonly onCanonicalizeDocument: (
    workspaceId: string,
    document: WorkspaceDocumentListItem,
  ) => void;
}

export function WorkspaceDocumentsView(props: WorkspaceDocumentsViewProps) {
  const ctx = useOptionalWorkspaceTasksSession();
  if (!ctx) return null;
  return <WorkspaceDocumentsLoaded {...props} />;
}

export function WorkspaceNewDocumentButton({
  onCreated,
}: {
  readonly onCreated: (document: WorkspaceDocumentListItem) => void;
}) {
  const ctx = useOptionalWorkspaceTasksSession();
  if (!ctx || !ctx.canMutate) return null;
  const { session, currentAccountId } = ctx;

  function handleCreate() {
    const id = createDocumentId();
    const mutation = createDocumentOptimistically(session, { id, title: "" }, currentAccountId);
    trackPendingDocumentCreate(id, mutation);
    const created = session.getCollection(documentsCollectionDescriptor).get(id);
    if (created) onCreated(created);
  }

  return (
    <button
      type="button"
      data-slot="workspace-new-document-button"
      onClick={handleCreate}
      className="inline-flex h-7.5 flex-none cursor-pointer items-center gap-1.5 rounded-capsule border-0 bg-accent pr-3.5 pl-3 text-body font-semibold text-fg-on-accent outline-none hover:opacity-90 focus-visible:ring-2 focus-visible:ring-line-focus"
    >
      <Plus aria-hidden="true" className="size-3" strokeWidth={2} />
      <span>New Document</span>
    </button>
  );
}

function WorkspaceDocumentsLoaded({
  selectedReference,
  onOpenDocument,
  onCanonicalizeDocument,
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
    toastNotice,
    undoLast,
    recordWorkspaceUndo,
    showInfoToast,
    dismissToast,
    getAuthToken,
    setCollabRoomActive,
  } = useWorkspaceTasksSession();
  const documentsQuery = useWorkspaceDocuments(session);
  const allDocuments = documentsQuery.items;
  const active = activeDocuments(allDocuments);

  const [expandedIds, setExpandedIds] = useState<ReadonlySet<string>>(() => new Set());
  const [trackedExpandedForId, setTrackedExpandedForId] = useState<string | undefined>(undefined);
  const [trashOpen, setTrashOpen] = useState(false);
  const [justCreatedId, setJustCreatedId] = useState<string | null>(null);
  const [clockNow, setClockNow] = useState(() => Date.now());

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
      setExpandedIds((prev) => {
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
    setExpandedIds((prev) => {
      const next = new Set(prev);
      if (next.has(documentId)) next.delete(documentId);
      else next.add(documentId);
      return next;
    });
  }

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

  return (
    <div data-slot="workspace-documents-view" className="relative flex min-h-0 flex-1">
      <DocumentTree
        nodes={treeNodes}
        selectedDocumentId={selectedDocument && !isSelectedDeleted ? selectedDocument.id : null}
        trashOpen={trashOpen}
        canMutate={canMutate}
        onSelectDocument={handleSelectDocument}
        onToggleExpand={handleToggleExpand}
        onCreateRoot={() => createDocument()}
        onAddChild={(parent) => createDocument(parent)}
        onDeleteDocument={handleDeleteDocument}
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
          readOnly={!canMutate || isSelectedDeleted}
          autoFocusTitle={justCreatedId === selectedDocument.id}
          getToken={getAuthToken}
          onSelectDocument={handleSelectDocument}
          onActiveRoomChange={setCollabRoomActive}
          deleteRootDocument={deleteRootDocument}
          canRestoreDeleted={canRestoreSelected}
          onRestoreDeleted={handleRestoreDocument}
        />
      ) : (
        <section aria-label="Document editor" className="flex min-w-0 flex-1 flex-col" />
      )}

      {toastNotice && (
        <TaskUndoToast notice={toastNotice} onUndo={undoLast} onDismiss={dismissToast} />
      )}
    </div>
  );
}

import {
  createDocumentOptimistically,
  documentsCollectionDescriptor,
  moveDocumentOptimistically,
  setDocumentIconOptimistically,
} from "@sigo/documents/client";
import {
  createDocumentId,
  documentLinkReference,
  findLinkedDocument,
  type MoveDocumentInput,
  type WorkspaceDocumentListItem,
} from "@sigo/documents/contract";
import { useWorkspaceDocuments } from "@sigo/documents/headless";
import { Plus } from "lucide-react";
import { useEffect, useEffectEvent, useState } from "react";

import { pageHrefOr } from "../account/page-location.ts";
import { useDesktopBridge } from "../desktop/use-desktop-bridge.ts";
import {
  copyTextToClipboard,
  TaskUndoToast,
  useOptionalWorkspaceTasksSession,
  useWorkspaceTasksSession,
} from "../tasks/index.ts";
import { buildWorkspaceResourceShareUrl } from "../tasks/task-detail-helpers.ts";
import { trackPendingDocumentCreate } from "./document-create-tracker.ts";
import { DocumentEditor } from "./document-editor.tsx";
import { DocumentEmptyState } from "./document-empty-state.tsx";
import { DocumentIconDialog } from "./document-icons.tsx";
import { DocumentMoveDialog } from "./document-move-dialog.tsx";
import { computeMoveIntoParentPayload } from "./document-tree-dnd.ts";
import {
  activeDocuments,
  buildDocumentTree,
  displayDocumentTitle,
  documentAncestorIds,
  documentBreadcrumb,
} from "./document-tree-model.ts";
import { readExpandedDocumentIds, writeExpandedDocumentIds } from "./document-tree-storage.ts";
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
    canMutate,
    isOffline,
    isDesktop,
    toastNotice,
    undoLast,
    showInfoToast,
    dismissToast,
    getAuthToken,
    setCollabRoomActive,
    setCollabPendingCount,
  } = useWorkspaceTasksSession();
  const bridge = useDesktopBridge();
  const documentsQuery = useWorkspaceDocuments(session);
  const active = activeDocuments(documentsQuery.items);

  const [expandedIds, setExpandedIds] = useState<ReadonlySet<string>>(() =>
    readExpandedDocumentIds(serviceOrigin, workspace.id),
  );
  const [trackedExpandedForId, setTrackedExpandedForId] = useState<string | undefined>(undefined);
  const [trashOpen, setTrashOpen] = useState(false);
  const [justCreatedId, setJustCreatedId] = useState<string | null>(null);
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

  const linkedDocument = selectedReference
    ? findLinkedDocument(active, selectedReference)
    : undefined;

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
  const selectedDocument = trashOpen ? undefined : (linkedDocument ?? fallbackDocument);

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
    const href = new URL(pageHrefOr("https://sigo.sh/"));
    const service = href.searchParams.get("service");
    const base = new URL("/", href);
    if (service) base.searchParams.set("service", service);
    const url = buildWorkspaceResourceShareUrl(
      base.href,
      workspace.id,
      { kind: "document", id: documentLinkReference(document) },
      { serviceOrigin },
    );
    try {
      const clipboard = bridge?.clipboard;
      const copied = clipboard
        ? await clipboard.writeText(url).then(() => true)
        : await copyTextToClipboard(url);
      if (copied) {
        showInfoToast(`Copied link to ${displayDocumentTitle(document.title)}`);
        return;
      }
    } catch {
      // Clipboard may be denied or unavailable in this browser context.
    }
    showInfoToast("Could not copy the Document link.");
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

  const memberSelf = members.find((member) => member.you || member.accountId === currentAccountId);
  const currentUser = {
    accountId: currentAccountId,
    name: memberSelf?.name ?? "Member",
  };

  const isEmpty = active.length === 0 && !trashOpen;
  const breadcrumb = selectedDocument ? documentBreadcrumb(active, selectedDocument.id) : [];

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
        selectedDocumentId={selectedDocument?.id ?? null}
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
        onDeleteDocument={onDeleteDocument}
        onToggleTrash={() => setTrashOpen((open) => !open)}
      />

      {trashOpen ? (
        <section
          aria-label="Trash"
          data-slot="documents-trash-placeholder"
          className="flex min-w-0 flex-1 flex-col overflow-y-auto px-6 py-8"
        >
          <div className="mx-auto flex w-full max-w-174 flex-col gap-4">
            <div className="flex flex-col gap-1">
              <h2 className="m-0 text-title-lg font-semibold text-fg">Trash</h2>
              <p className="m-0 text-body text-fg-muted">
                Deleted Documents stay here for 30 days with the Documents nested under them. The
                person who deleted one or the Workspace Owner can restore it.
              </p>
            </div>
            <p className="m-0 text-body text-fg-subtle">Trash is empty.</p>
          </div>
        </section>
      ) : isEmpty ? (
        <section aria-label="No Document open" className="flex min-w-0 flex-1 flex-col">
          <DocumentEmptyState
            workspaceName={workspace.name}
            canMutate={canMutate}
            onCreateDocument={() => createDocument()}
          />
        </section>
      ) : selectedReference && !linkedDocument && documentsQuery.isReady ? (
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
          readOnly={!canMutate}
          autoFocusTitle={justCreatedId === selectedDocument.id}
          focusTitleNonce={
            focusTitleRequest?.documentId === selectedDocument.id
              ? focusTitleRequest.nonce
              : undefined
          }
          onOpenIconPicker={canMutate ? () => setIconDialogDocId(selectedDocument.id) : undefined}
          getToken={getAuthToken}
          onSelectDocument={handleSelectDocument}
          onActiveRoomChange={setCollabRoomActive}
          onPendingChangesChange={setCollabPendingCount}
        />
      ) : (
        <section aria-label="Document editor" className="flex min-w-0 flex-1 flex-col" />
      )}

      <DocumentMoveDialog
        open={moveDialogDocument !== null}
        sourceDocument={moveDialogDocument}
        documents={active}
        onSelectTargetParent={(targetParentId) => {
          if (!moveDialogDocument) return;
          const payload = computeMoveIntoParentPayload(
            active,
            moveDialogDocument.id,
            targetParentId,
          );
          if (payload) handleMoveDocument(payload);
        }}
        onOpenChange={(open) => {
          if (!open) setMoveDialogDocId(null);
        }}
      />

      {iconDialogDocument && (
        <DocumentIconDialog
          open={true}
          documentTitle={displayDocumentTitle(iconDialogDocument.title)}
          currentIcon={iconDialogDocument.icon}
          onSelectIcon={(icon) => handleSetIcon(iconDialogDocument.id, icon)}
          onOpenChange={(open) => {
            if (!open) setIconDialogDocId(null);
          }}
        />
      )}

      {toastNotice && (
        <TaskUndoToast notice={toastNotice} onUndo={undoLast} onDismiss={dismissToast} />
      )}
    </div>
  );
}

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
  type MoveDocumentInput,
  type WorkspaceDocumentListItem,
} from "@sigo/documents/contract";
import { useWorkspaceDocuments } from "@sigo/documents/headless";
import type { WorkspaceRole } from "@sigo/workspaces/contract";
import type { WorkspaceSyncSession } from "@sigo/workspaces/headless";
import { Plus } from "lucide-react";

import { pageHrefOr } from "../account/page-location.ts";
import {
  copyTextToClipboard,
  useOptionalWorkspaceTasksSession,
  useWorkspaceTasksSession,
} from "../tasks/index.ts";
import { buildWorkspaceResourceShareUrl } from "../tasks/task-detail-helpers.ts";
import {
  markDocumentAutoFocusTitle,
  trackPendingDocumentCreate,
} from "./document-create-tracker.ts";
import { DocumentIconDialog } from "./document-icons.tsx";
import { DocumentMoveDialog } from "./document-move-dialog.tsx";
import { recordDocumentOpenedOffline } from "./document-offline-manager.ts";
import {
  formatDeleteUndoToastMessage,
  formatRestoreTopLevelNotice,
} from "./document-trash-model.ts";
import { computeMoveIntoParentPayload } from "./document-tree-dnd.ts";
import { displayDocumentTitle, documentBreadcrumb } from "./document-tree-model.ts";

// Secondary Document workbench actions & modal dialogs split out of `workspace-documents-view.tsx`.

export function createWorkspaceDocumentEntry(options: {
  readonly workspaceId: string;
  readonly session: WorkspaceSyncSession;
  readonly accountId: string | null;
  readonly parentId?: string | undefined;
}): { readonly id: string; readonly document: WorkspaceDocumentListItem | undefined } {
  const id = createDocumentId();
  const mutation = createDocumentOptimistically(
    options.session,
    {
      id,
      title: "",
      ...(options.parentId && { parentId: options.parentId }),
    },
    options.accountId,
  );
  trackPendingDocumentCreate(id, mutation);
  markDocumentAutoFocusTitle(id);
  void recordDocumentOpenedOffline(options.workspaceId, id, {
    markComplete: true,
    syncedAt: null,
  });
  return {
    id,
    document: options.session.getCollection(documentsCollectionDescriptor).get(id),
  };
}

interface WorkspaceNewDocumentButtonProps {
  readonly onCreated: (document: WorkspaceDocumentListItem) => void;
}

export function WorkspaceNewDocumentButton(props: WorkspaceNewDocumentButtonProps) {
  const ctx = useOptionalWorkspaceTasksSession();
  return ctx?.canMutate ? <NewDocumentBarAction {...props} /> : null;
}

/** Hidden while there is no Document: the empty page has the same button (rule M9). */
function NewDocumentBarAction({ onCreated }: WorkspaceNewDocumentButtonProps) {
  const { workspace, session, currentAccountId } = useWorkspaceTasksSession();
  const { items } = useWorkspaceDocuments(session);
  if (!items.some((document) => document.deletedAt === null)) return null;

  function handleCreate() {
    const { document } = createWorkspaceDocumentEntry({
      workspaceId: workspace.id,
      session,
      accountId: currentAccountId,
    });
    if (document) onCreated(document);
  }

  return (
    <button
      type="button"
      data-slot="workspace-new-document-button"
      onClick={handleCreate}
      className="inline-flex h-7.5 flex-none cursor-pointer items-center gap-1.5 rounded-capsule border-0 bg-fill-primary pr-3.5 pl-3 text-body font-semibold text-fg-on-primary outline-none hover:opacity-90 focus-visible:ring-2 focus-visible:ring-line-focus"
    >
      <Plus aria-hidden="true" className="size-3" strokeWidth={2} />
      <span>New Document</span>
    </button>
  );
}

export async function copyWorkspaceDocumentLink(input: {
  readonly workspaceId: string;
  readonly serviceOrigin: string;
  readonly document: WorkspaceDocumentListItem;
  readonly clipboard?: { readonly writeText: (text: string) => Promise<void> } | undefined;
}): Promise<string> {
  const href = new URL(pageHrefOr("https://sigo.sh/"));
  const service = href.searchParams.get("service");
  const base = new URL("/", href);
  if (service) base.searchParams.set("service", service);
  const url = buildWorkspaceResourceShareUrl(
    base.href,
    input.workspaceId,
    { kind: "document", id: documentLinkReference(input.document) },
    { serviceOrigin: input.serviceOrigin },
  );
  try {
    const copied = input.clipboard
      ? await input.clipboard.writeText(url).then(() => true)
      : await copyTextToClipboard(url);
    if (copied) {
      return `Copied link to ${displayDocumentTitle(input.document.title)}`;
    }
  } catch {
    // Clipboard may be denied or unavailable in this browser context.
  }
  return "Could not copy the Document link.";
}

export function restoreWorkspaceDocumentWithNotice(
  session: WorkspaceSyncSession,
  documentId: string,
  showInfoToast: (message: string) => void,
): void {
  const handle = restoreDocumentOptimistically(session, documentId);
  if (!handle) return;
  void handle.confirmed
    .then((result) => {
      if (result.movedToTopLevel) {
        showInfoToast(formatRestoreTopLevelNotice(result.document.title, result.formerParentTitle));
      }
    })
    .catch(() => undefined);
}

export function deleteWorkspaceDocumentWithUndo(options: {
  readonly session: WorkspaceSyncSession;
  readonly document: WorkspaceDocumentListItem;
  readonly accountId: string | null;
  readonly memberName: string | null;
  readonly recordWorkspaceUndo: (mutationId: string, label: string, undo: () => void) => void;
  readonly showInfoToast: (message: string) => void;
}): void {
  const handle = deleteDocumentOptimistically(options.session, options.document.id, {
    accountId: options.accountId,
    name: options.memberName,
  });
  if (!handle) return;
  void handle.confirmed.catch(() => undefined);
  const label = formatDeleteUndoToastMessage(options.document.title, handle.nestedCount);
  options.recordWorkspaceUndo(handle.mutationId, label, () => {
    restoreWorkspaceDocumentWithNotice(options.session, handle.document.id, options.showInfoToast);
  });
}

export function deriveSelectedDocumentViewState(options: {
  readonly allDocuments: readonly WorkspaceDocumentListItem[];
  readonly selectedDocument: WorkspaceDocumentListItem | undefined;
  readonly activeCount: number;
  readonly visibleCount: number;
  readonly trashOpen: boolean;
  readonly isOffline: boolean;
  readonly isOfflineReady: (documentId: string) => boolean;
  readonly canMutate: boolean;
  readonly currentAccountId: string | null;
  readonly role: WorkspaceRole;
  readonly now: number;
}) {
  const { selectedDocument } = options;
  const isSelectedDeleted = selectedDocument !== undefined && selectedDocument.deletedAt !== null;
  const deleteRootDocument =
    isSelectedDeleted && selectedDocument.deleteRootId
      ? options.allDocuments.find((doc) => doc.id === selectedDocument.deleteRootId)
      : undefined;
  const restoreCandidate = deleteRootDocument ?? selectedDocument;
  const canRestoreSelected =
    isSelectedDeleted &&
    restoreCandidate !== undefined &&
    options.canMutate &&
    canRestoreDocument({
      document: restoreCandidate,
      accountId: options.currentAccountId,
      role: options.role,
      now: options.now,
    });
  const isEmpty = options.activeCount === 0 && !options.trashOpen && !isSelectedDeleted;
  const isSelectedOfflineUnavailable =
    options.isOffline &&
    !options.trashOpen &&
    !isSelectedDeleted &&
    selectedDocument !== undefined &&
    !options.isOfflineReady(selectedDocument.id);
  const hasNoOfflineDocuments =
    options.isOffline &&
    !options.trashOpen &&
    !isSelectedDeleted &&
    options.activeCount > 0 &&
    options.visibleCount === 0;
  const breadcrumb = selectedDocument
    ? documentBreadcrumb(options.allDocuments, selectedDocument.id, {
        includeDeleted: isSelectedDeleted,
      })
    : [];
  return {
    isSelectedDeleted,
    deleteRootDocument,
    canRestoreSelected,
    isEmpty,
    isSelectedOfflineUnavailable,
    hasNoOfflineDocuments,
    breadcrumb,
  };
}

export interface WorkspaceDocumentDialogsProps {
  readonly activeDocuments: readonly WorkspaceDocumentListItem[];
  readonly moveDialogDocument: WorkspaceDocumentListItem | null;
  readonly iconDialogDocument: WorkspaceDocumentListItem | null;
  readonly onMoveDocument: (input: MoveDocumentInput) => void;
  readonly onCloseMoveDialog: () => void;
  readonly onSetIcon: (documentId: string, icon: string | null) => void;
  readonly onCloseIconDialog: () => void;
}

export function WorkspaceDocumentDialogs({
  activeDocuments,
  moveDialogDocument,
  iconDialogDocument,
  onMoveDocument,
  onCloseMoveDialog,
  onSetIcon,
  onCloseIconDialog,
}: WorkspaceDocumentDialogsProps) {
  return (
    <>
      <DocumentMoveDialog
        open={moveDialogDocument !== null}
        sourceDocument={moveDialogDocument}
        documents={activeDocuments}
        onSelectTargetParent={(targetParentId) => {
          if (!moveDialogDocument) return;
          const payload = computeMoveIntoParentPayload(
            activeDocuments,
            moveDialogDocument.id,
            targetParentId,
          );
          if (payload) onMoveDocument(payload);
        }}
        onOpenChange={(open) => {
          if (!open) onCloseMoveDialog();
        }}
      />

      {iconDialogDocument && (
        <DocumentIconDialog
          open={true}
          documentTitle={displayDocumentTitle(iconDialogDocument.title)}
          currentIcon={iconDialogDocument.icon}
          onSelectIcon={(icon) => onSetIcon(iconDialogDocument.id, icon)}
          onOpenChange={(open) => {
            if (!open) onCloseIconDialog();
          }}
        />
      )}
    </>
  );
}

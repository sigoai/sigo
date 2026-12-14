import {
  createDocumentOptimistically,
  documentsCollectionDescriptor,
} from "@sigo/documents/client";
import {
  createDocumentId,
  documentLinkReference,
  type MoveDocumentInput,
  type WorkspaceDocumentListItem,
} from "@sigo/documents/contract";
import { Plus } from "lucide-react";

import { pageHrefOr } from "../account/page-location.ts";
import { copyTextToClipboard, useOptionalWorkspaceTasksSession } from "../tasks/index.ts";
import { buildWorkspaceResourceShareUrl } from "../tasks/task-detail-helpers.ts";
import { trackPendingDocumentCreate } from "./document-create-tracker.ts";
import { DocumentIconDialog } from "./document-icons.tsx";
import { DocumentMoveDialog } from "./document-move-dialog.tsx";
import { computeMoveIntoParentPayload } from "./document-tree-dnd.ts";
import { displayDocumentTitle } from "./document-tree-model.ts";

// Secondary Document workbench actions & modal dialogs split out of `workspace-documents-view.tsx`.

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

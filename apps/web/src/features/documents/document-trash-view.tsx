import type { TrashDocumentItem, WorkspaceDocumentListItem } from "@sigo/documents/contract";
import type { WorkspaceMember, WorkspaceRole } from "@sigo/workspaces/contract";
import { FileText, Trash2 } from "lucide-react";

import { cn } from "../../ui/index.ts";
import {
  formatTrashMetaLine,
  formatTrashWhoCanRestore,
  resolveDeleterName,
} from "./document-trash-model.ts";
import { displayDocumentTitle } from "./document-tree-model.ts";

// Trash view for Deleted Documents matching `DeskWorkspaceDocuments` `trash` state (Decision 0077, ADR-0069).

export interface DocumentTrashViewProps {
  readonly items: readonly TrashDocumentItem[];
  readonly currentAccountId: string | null;
  readonly role: WorkspaceRole;
  readonly members: readonly WorkspaceMember[];
  readonly now: number;
  readonly onRestore: (document: WorkspaceDocumentListItem) => void;
}

export function DocumentTrashView({
  items,
  currentAccountId,
  role,
  members,
  now,
  onRestore,
}: DocumentTrashViewProps) {
  return (
    <section
      aria-label="Trash"
      data-slot="documents-trash-view"
      className="thin-scroll flex min-w-0 flex-1 flex-col overflow-y-auto px-6 py-8"
    >
      <div className="mx-auto flex w-full max-w-174 flex-col gap-4">
        <div className="flex flex-col gap-1">
          <h2 className="m-0 text-title-lg font-semibold text-fg">Trash</h2>
          <p className="m-0 text-body text-fg-muted">
            Deleted Documents stay here for 30 days with the Documents nested under them. The person
            who deleted one or the Workspace Owner can restore it.
          </p>
        </div>

        {items.length === 0 ? (
          <p data-slot="documents-trash-empty" className="m-0 text-body text-fg-subtle">
            Trash is empty.
          </p>
        ) : (
          <div
            role="list"
            aria-label="Deleted Documents"
            data-slot="documents-trash-list"
            className="flex flex-col rounded-card ring-1 ring-line-hair ring-inset"
          >
            {items.map((item, index) => {
              const title = displayDocumentTitle(item.document.title);
              const meta = formatTrashMetaLine({
                nestedCount: item.nestedCount,
                deletedBy: item.deletedBy,
                deletedByName: item.deletedByName,
                deletedAt: item.deletedAt,
                daysRemaining: item.daysRemaining,
                currentAccountId,
                members,
                now,
              });
              const whoLabel = formatTrashWhoCanRestore({
                deletedBy: item.deletedBy,
                deletedByName: item.deletedByName,
                members,
              });
              return (
                <div
                  key={item.document.id}
                  role="listitem"
                  data-slot="document-trash-row"
                  data-document-id={item.document.id}
                  className={cn(
                    "flex min-h-14 items-center gap-3 py-2 pr-3 pl-3.5",
                    index > 0 && "border-t border-line-hair",
                  )}
                >
                  <FileText
                    aria-hidden="true"
                    className="size-4 flex-none text-fg-subtle"
                    strokeWidth={1.4}
                  />
                  <span className="flex min-w-0 flex-1 flex-col">
                    <span className="truncate font-medium text-fg">{title}</span>
                    <span className="text-label text-fg-subtle">{meta}</span>
                  </span>
                  {item.canRestore ? (
                    <button
                      type="button"
                      data-slot="document-trash-restore"
                      onClick={() => onRestore(item.document)}
                      className="font-inherit h-7 flex-none cursor-pointer rounded-capsule border-0 bg-fill-regular px-3 font-medium text-fg outline-none hover:bg-fill-hover focus-visible:ring-2 focus-visible:ring-line-focus"
                    >
                      Restore
                    </button>
                  ) : role === "member" ? (
                    <span
                      data-slot="document-trash-who"
                      className="flex-none text-label text-fg-subtle"
                    >
                      {whoLabel}
                    </span>
                  ) : null}
                </div>
              );
            })}
          </div>
        )}
      </div>
    </section>
  );
}

export interface DocumentDeletedBannerProps {
  readonly document: WorkspaceDocumentListItem;
  readonly deleteRootDocument?: WorkspaceDocumentListItem | undefined;
  readonly members: readonly WorkspaceMember[];
  readonly canRestore?: boolean | undefined;
  readonly onRestore?: ((document: WorkspaceDocumentListItem) => void) | undefined;
}

export function DocumentDeletedBanner({
  document,
  deleteRootDocument,
  members,
  canRestore,
  onRestore,
}: DocumentDeletedBannerProps) {
  const restoreTarget = deleteRootDocument ?? document;
  const deleterLabel =
    resolveDeleterName(restoreTarget.deletedBy, restoreTarget.deletedByName, members) ??
    "a Workspace member";
  const message =
    deleteRootDocument && deleteRootDocument.id !== document.id
      ? `This Document was deleted with ${displayDocumentTitle(deleteRootDocument.title)} by ${deleterLabel}. It is read-only until restored.`
      : `This Document was deleted by ${deleterLabel}. It is read-only until restored.`;

  return (
    <div
      role="status"
      data-slot="document-deleted-banner"
      className="mb-5 flex items-center gap-3 rounded-card bg-status-attention-dim px-3 py-2.5 text-body text-fg ring-1 ring-line-hair ring-inset"
    >
      <Trash2 aria-hidden="true" className="size-4 flex-none text-danger" strokeWidth={1.5} />
      <span className="min-w-0 flex-1 text-label font-medium text-fg">{message}</span>
      {canRestore && onRestore && (
        <button
          type="button"
          data-slot="document-deleted-banner-restore"
          onClick={() => onRestore(restoreTarget)}
          className="font-inherit h-7 flex-none cursor-pointer rounded-capsule border-0 bg-fill-regular px-3 text-label font-semibold text-fg outline-none hover:bg-fill-hover focus-visible:ring-2 focus-visible:ring-line-focus"
        >
          Restore
        </button>
      )}
    </div>
  );
}

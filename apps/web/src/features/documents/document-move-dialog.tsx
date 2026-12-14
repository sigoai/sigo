import { documentSubtreeIds, type WorkspaceDocumentListItem } from "@sigo/documents/contract";
import { FolderRoot } from "lucide-react";
import type { CSSProperties } from "react";

import { cn, Dialog, DialogContent, DialogDescription, DialogTitle } from "../../ui/index.ts";
import { DocumentIcon } from "./document-icons.tsx";
import { buildDocumentTree, displayDocumentTitle } from "./document-tree-model.ts";

// Target picker for moving a Document from the row context menu (`Move to…`).
// Disables the Document itself and every descendant so cycles cannot be selected.

export interface DocumentMoveDialogProps {
  readonly open: boolean;
  readonly sourceDocument: WorkspaceDocumentListItem | null;
  readonly documents: readonly WorkspaceDocumentListItem[];
  readonly onSelectTargetParent: (parentId: string | null) => void;
  readonly onOpenChange: (open: boolean) => void;
}

export function DocumentMoveDialog({
  open,
  sourceDocument,
  documents,
  onSelectTargetParent,
  onOpenChange,
}: DocumentMoveDialogProps) {
  if (!sourceDocument) return null;

  const sourceTitle = displayDocumentTitle(sourceDocument.title);
  const invalidIds = documentSubtreeIds(documents, sourceDocument.id);
  const allExpanded = new Set(documents.map((doc) => doc.id));
  const allNodes = buildDocumentTree(documents, allExpanded);
  const isAlreadyRoot = sourceDocument.parentId === null;

  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent size="sm" data-slot="document-move-dialog">
        <DialogTitle>Move {sourceTitle}</DialogTitle>
        <DialogDescription>
          Choose a new parent Document or move to the top level. Nested Documents stay inside this
          subtree.
        </DialogDescription>
        <div
          role="listbox"
          aria-label="Move target"
          className="thin-scroll flex max-h-72 flex-col gap-0.5 overflow-y-auto pt-1"
        >
          <button
            type="button"
            role="option"
            aria-selected={isAlreadyRoot}
            data-move-target="root"
            onClick={() => {
              onSelectTargetParent(null);
              onOpenChange(false);
            }}
            className={cn(
              "flex h-8 w-full cursor-pointer items-center gap-2 rounded-inner border-0 px-2 text-left text-body outline-none focus-visible:ring-2 focus-visible:ring-line-focus",
              isAlreadyRoot
                ? "bg-fill-selected font-medium text-fg"
                : "bg-transparent text-fg hover:bg-fill-hover",
            )}
          >
            <FolderRoot aria-hidden="true" className="size-3.5 flex-none text-fg-subtle" />
            <span className="min-w-0 flex-1 truncate">Top level</span>
            {isAlreadyRoot && <span className="text-caption text-fg-subtle">Current</span>}
          </button>

          {allNodes.map((node) => {
            const target = node.document;
            const title = displayDocumentTitle(target.title);
            const isSelf = target.id === sourceDocument.id;
            const isInvalid = invalidIds.has(target.id);
            const isCurrentParent = sourceDocument.parentId === target.id;
            const depthStyle = { "--doc-tree-depth": String(node.level - 1) } as CSSProperties;

            return (
              <button
                key={target.id}
                type="button"
                role="option"
                aria-selected={isCurrentParent}
                aria-disabled={isInvalid}
                disabled={isInvalid}
                data-move-target={target.id}
                style={depthStyle}
                onClick={() => {
                  if (isInvalid) return;
                  onSelectTargetParent(target.id);
                  onOpenChange(false);
                }}
                className={cn(
                  "sigo-doc-tree-row flex h-8 w-full items-center gap-2 rounded-inner border-0 text-left text-body outline-none focus-visible:ring-2 focus-visible:ring-line-focus",
                  isInvalid
                    ? "cursor-not-allowed bg-transparent text-fg-subtle opacity-50"
                    : isCurrentParent
                      ? "cursor-pointer bg-fill-selected font-medium text-fg"
                      : "cursor-pointer bg-transparent text-fg hover:bg-fill-hover",
                )}
              >
                <DocumentIcon
                  icon={target.icon}
                  className="size-3.5 flex-none text-fg-subtle"
                  strokeWidth={1.5}
                />
                <span className="min-w-0 flex-1 truncate">{title}</span>
                {isSelf && <span className="text-caption text-fg-subtle">Current</span>}
                {!isSelf && isInvalid && (
                  <span className="text-caption text-fg-subtle">Nested inside</span>
                )}
                {isCurrentParent && <span className="text-caption text-fg-subtle">Parent</span>}
              </button>
            );
          })}
        </div>
      </DialogContent>
    </Dialog>
  );
}

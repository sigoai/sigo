import type { WorkspaceDocumentListItem } from "@sigo/documents/contract";
import { ChevronRight, FileText, Plus, Trash2 } from "lucide-react";
import type { CSSProperties, MouseEvent, ReactNode } from "react";

import { cn } from "../../ui/index.ts";
import { displayDocumentTitle, type DocumentTreeNode } from "./document-tree-model.ts";

// Single row in the Workspace Document tree (Decision 0077, DeskWorkspaceDocuments).
// Exposes optional `onContextMenu` and `renderTrailingActions` hooks so SIGO-793 / SIGO-794 / SIGO-800
// can attach drag-and-drop and the row context menu cleanly.

export interface DocumentTreeRowProps {
  readonly node: DocumentTreeNode;
  readonly selected: boolean;
  readonly canMutate: boolean;
  readonly onSelect: (document: WorkspaceDocumentListItem) => void;
  readonly onToggleExpand: (documentId: string) => void;
  readonly onAddChild: (parent: WorkspaceDocumentListItem) => void;
  readonly onDeleteDocument?: ((document: WorkspaceDocumentListItem) => void) | undefined;
  readonly onContextMenu?:
    | ((event: MouseEvent, document: WorkspaceDocumentListItem) => void)
    | undefined;
  readonly renderTrailingActions?: ((document: WorkspaceDocumentListItem) => ReactNode) | undefined;
}

export function DocumentTreeRow({
  node,
  selected,
  canMutate,
  onSelect,
  onToggleExpand,
  onAddChild,
  onDeleteDocument,
  onContextMenu,
  renderTrailingActions,
}: DocumentTreeRowProps) {
  const { document, level, hasChildren, expanded } = node;
  const title = displayDocumentTitle(document.title);
  const depthStyle = { "--doc-tree-depth": String(level - 1) } as CSSProperties;

  return (
    <div
      role="treeitem"
      aria-level={level}
      aria-expanded={hasChildren ? expanded : undefined}
      aria-selected={selected}
      data-slot="document-tree-row"
      data-document-id={document.id}
      style={depthStyle}
      onContextMenu={onContextMenu ? (event) => onContextMenu(event, document) : undefined}
      className={cn(
        "sigo-doc-tree-row group/row flex h-7 flex-none items-center gap-1.5 rounded-inner text-body",
        selected
          ? "bg-fill-selected font-medium text-fg"
          : "text-fg-muted hover:bg-fill-hover hover:text-fg",
      )}
    >
      <span className="grid size-3.5 flex-none place-items-center text-fg-subtle">
        {hasChildren && (
          <button
            type="button"
            aria-label={expanded ? `Collapse ${title}` : `Expand ${title}`}
            onClick={(event) => {
              event.stopPropagation();
              onToggleExpand(document.id);
            }}
            className="grid size-3.5 cursor-pointer place-items-center rounded-inner border-0 bg-transparent p-0 text-fg-subtle outline-none hover:text-fg focus-visible:ring-2 focus-visible:ring-line-focus"
          >
            <ChevronRight
              aria-hidden="true"
              className={cn("size-2.5 transition-transform", expanded && "rotate-90")}
              strokeWidth={2}
            />
          </button>
        )}
      </span>

      <button
        type="button"
        onClick={() => onSelect(document)}
        className="font-inherit flex min-w-0 flex-1 cursor-pointer items-center gap-1.5 border-0 bg-transparent p-0 text-left text-inherit outline-none focus-visible:ring-2 focus-visible:ring-line-focus"
      >
        <FileText
          aria-hidden="true"
          className="size-3.5 flex-none text-fg-subtle"
          strokeWidth={1.5}
        />
        <span className="min-w-0 flex-1 truncate">{title}</span>
      </button>

      {renderTrailingActions ? (
        renderTrailingActions(document)
      ) : canMutate ? (
        <span className="flex flex-none items-center gap-0.5">
          {onDeleteDocument && (
            <button
              type="button"
              aria-label={`Delete ${title}`}
              data-slot="document-tree-delete"
              onClick={(event) => {
                event.stopPropagation();
                onDeleteDocument(document);
              }}
              className="pointer-events-none grid h-5 w-0 flex-none cursor-pointer place-items-center overflow-hidden rounded-inner border-0 bg-transparent p-0 text-fg-muted opacity-0 outline-none group-hover/row:pointer-events-auto group-hover/row:w-5 group-hover/row:opacity-100 hover:bg-fill-regular hover:text-danger focus-visible:pointer-events-auto focus-visible:w-5 focus-visible:opacity-100 focus-visible:ring-2 focus-visible:ring-line-focus"
            >
              <Trash2 aria-hidden="true" className="size-3" strokeWidth={1.6} />
            </button>
          )}
          <button
            type="button"
            aria-label={`Add a Document inside ${title}`}
            onClick={(event) => {
              event.stopPropagation();
              onAddChild(document);
            }}
            className={cn(
              "grid h-5 flex-none cursor-pointer place-items-center overflow-hidden rounded-inner border-0 bg-transparent p-0 text-fg-muted outline-none hover:bg-fill-regular hover:text-fg focus-visible:pointer-events-auto focus-visible:w-5 focus-visible:opacity-100 focus-visible:ring-2 focus-visible:ring-line-focus",
              selected
                ? "w-5 opacity-100"
                : "pointer-events-none w-0 opacity-0 group-hover/row:pointer-events-auto group-hover/row:w-5 group-hover/row:opacity-100",
            )}
          >
            <Plus aria-hidden="true" className="size-3" strokeWidth={1.8} />
          </button>
        </span>
      ) : null}
    </div>
  );
}

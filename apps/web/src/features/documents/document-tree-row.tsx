import type { WorkspaceDocumentListItem } from "@sigo/documents/contract";
import { ChevronRight, MoreHorizontal, Plus } from "lucide-react";
import type { CSSProperties, DragEvent, MouseEvent, ReactNode } from "react";

import { cn } from "../../ui/index.ts";
import { DocumentIcon } from "./document-icons.tsx";
import type { DocumentDropPosition } from "./document-tree-dnd.ts";
import { displayDocumentTitle, type DocumentTreeNode } from "./document-tree-model.ts";

// Single row in the Workspace Document tree (Decision 0077, DeskWorkspaceDocuments).
// Supports drag-and-drop reorder/nesting, invalid-target indication, icon glyph, and row menu trigger.

export interface DocumentTreeRowProps {
  readonly unread?: boolean;
  readonly node: DocumentTreeNode;
  readonly selected: boolean;
  readonly menuOpen: boolean;
  readonly canMutate: boolean;
  readonly isDragging: boolean;
  readonly dropPosition: DocumentDropPosition | null;
  readonly dropInvalid: boolean;
  readonly onSelect: (document: WorkspaceDocumentListItem) => void;
  readonly onToggleExpand: (documentId: string) => void;
  readonly onAddChild: (parent: WorkspaceDocumentListItem) => void;
  readonly onOpenMenu: (
    document: WorkspaceDocumentListItem,
    anchor: { readonly x: number; readonly y: number },
  ) => void;
  readonly onContextMenu?:
    | ((event: MouseEvent, document: WorkspaceDocumentListItem) => void)
    | undefined;
  readonly onDragStart?:
    | ((event: DragEvent<HTMLDivElement>, document: WorkspaceDocumentListItem) => void)
    | undefined;
  readonly onDragOver?:
    | ((event: DragEvent<HTMLDivElement>, document: WorkspaceDocumentListItem) => void)
    | undefined;
  readonly onDragLeave?:
    | ((event: DragEvent<HTMLDivElement>, document: WorkspaceDocumentListItem) => void)
    | undefined;
  readonly onDrop?:
    | ((event: DragEvent<HTMLDivElement>, document: WorkspaceDocumentListItem) => void)
    | undefined;
  readonly onDragEnd?: (() => void) | undefined;
  readonly renderTrailingActions?: ((document: WorkspaceDocumentListItem) => ReactNode) | undefined;
}

export function DocumentTreeRow({
  unread,
  node,
  selected,
  menuOpen,
  canMutate,
  isDragging,
  dropPosition,
  dropInvalid,
  onSelect,
  onToggleExpand,
  onAddChild,
  onOpenMenu,
  onContextMenu,
  onDragStart,
  onDragOver,
  onDragLeave,
  onDrop,
  onDragEnd,
  renderTrailingActions,
}: DocumentTreeRowProps) {
  const { document, level, hasChildren, expanded } = node;
  const title = displayDocumentTitle(document.title);
  const depthStyle = { "--doc-tree-depth": String(level - 1) } as CSSProperties;
  const showNestHighlight = dropPosition === "inside" && !dropInvalid;
  const showLineBefore = dropPosition === "before" && !dropInvalid;
  const showLineAfter = dropPosition === "after" && !dropInvalid;

  return (
    <div
      role="treeitem"
      aria-level={level}
      aria-expanded={hasChildren ? expanded : undefined}
      aria-selected={selected}
      data-slot="document-tree-row"
      data-document-id={document.id}
      data-menu-open={menuOpen ? "true" : undefined}
      data-dragging={isDragging ? "true" : undefined}
      data-drop-position={dropPosition ?? undefined}
      data-drop-invalid={dropInvalid ? "true" : undefined}
      draggable={canMutate}
      style={depthStyle}
      onContextMenu={onContextMenu ? (event) => onContextMenu(event, document) : undefined}
      onDragStart={onDragStart ? (event) => onDragStart(event, document) : undefined}
      onDragOver={onDragOver ? (event) => onDragOver(event, document) : undefined}
      onDragLeave={onDragLeave ? (event) => onDragLeave(event, document) : undefined}
      onDrop={onDrop ? (event) => onDrop(event, document) : undefined}
      onDragEnd={onDragEnd}
      className={cn(
        "sigo-doc-tree-row group/row relative flex h-7 flex-none items-center gap-1.5 rounded-inner text-body",
        selected
          ? "bg-fill-selected font-medium text-fg"
          : menuOpen
            ? "bg-fill-hover text-fg"
            : "text-fg-muted hover:bg-fill-hover hover:text-fg",
        isDragging && "opacity-50",
        showNestHighlight && "bg-fill-selected text-fg ring-1 ring-accent ring-inset",
        dropInvalid &&
          "cursor-not-allowed bg-status-attention-dim text-fg-muted ring-1 ring-danger/50 ring-inset",
      )}
    >
      {showLineBefore && (
        <span
          aria-hidden="true"
          data-slot="document-drop-line"
          data-drop-edge="before"
          className="sigo-doc-drop-line pointer-events-none absolute top-0 z-10 h-0.5 rounded-capsule bg-accent"
        />
      )}
      {showLineAfter && (
        <span
          aria-hidden="true"
          data-slot="document-drop-line"
          data-drop-edge="after"
          className="sigo-doc-drop-line pointer-events-none absolute bottom-0 z-10 h-0.5 rounded-capsule bg-accent"
        />
      )}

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
        aria-label={unread ? title + ", new comments" : undefined}
        onClick={() => onSelect(document)}
        className="font-inherit flex min-w-0 flex-1 cursor-pointer items-center gap-1.5 border-0 bg-transparent p-0 text-left text-inherit outline-none focus-visible:ring-2 focus-visible:ring-line-focus"
      >
        <DocumentIcon
          icon={document.icon}
          className="size-3.5 flex-none text-fg-subtle"
          strokeWidth={1.5}
        />
        <span className={cn("min-w-0 flex-1 truncate", unread && "font-semibold text-fg")}>
          {title}
        </span>
      </button>

      {renderTrailingActions ? (
        renderTrailingActions(document)
      ) : menuOpen ? (
        <button
          type="button"
          aria-label={`More actions for ${title}`}
          aria-haspopup="menu"
          aria-expanded="true"
          data-slot="document-row-more"
          onClick={(event) => {
            event.stopPropagation();
            const rect = event.currentTarget.getBoundingClientRect();
            onOpenMenu(document, { x: rect.left, y: rect.bottom + 4 });
          }}
          className="grid size-5 flex-none cursor-pointer place-items-center rounded-inner border-0 bg-fill-regular p-0 text-fg-muted outline-none hover:text-fg focus-visible:ring-2 focus-visible:ring-line-focus"
        >
          <MoreHorizontal aria-hidden="true" className="size-3" strokeWidth={1.8} />
        </button>
      ) : (
        <span
          className={cn(
            "flex-none items-center gap-0.5",
            selected && canMutate
              ? "flex"
              : "hidden group-focus-within/row:flex group-hover/row:flex",
          )}
        >
          <button
            type="button"
            aria-label={`More actions for ${title}`}
            aria-haspopup="menu"
            aria-expanded="false"
            data-slot="document-row-more"
            onClick={(event) => {
              event.stopPropagation();
              const rect = event.currentTarget.getBoundingClientRect();
              onOpenMenu(document, { x: rect.left, y: rect.bottom + 4 });
            }}
            className={cn(
              "size-5 flex-none cursor-pointer place-items-center rounded-inner border-0 bg-transparent p-0 text-fg-muted outline-none hover:bg-fill-regular hover:text-fg focus-visible:grid focus-visible:ring-2 focus-visible:ring-line-focus",
              selected && canMutate
                ? "hidden group-focus-within/row:grid group-hover/row:grid"
                : "grid",
            )}
          >
            <MoreHorizontal aria-hidden="true" className="size-3" strokeWidth={1.8} />
          </button>
          {canMutate && (
            <button
              type="button"
              aria-label={`Add a Document inside ${title}`}
              onClick={(event) => {
                event.stopPropagation();
                onAddChild(document);
              }}
              className="grid size-5 flex-none cursor-pointer place-items-center rounded-inner border-0 bg-transparent p-0 text-fg-muted outline-none hover:bg-fill-regular hover:text-fg focus-visible:ring-2 focus-visible:ring-line-focus"
            >
              <Plus aria-hidden="true" className="size-3" strokeWidth={1.8} />
            </button>
          )}
        </span>
      )}
    </div>
  );
}

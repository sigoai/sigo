import type { MoveDocumentInput, WorkspaceDocumentListItem } from "@sigo/documents/contract";
import { List, Plus, Trash2 } from "lucide-react";
import {
  createContext,
  useRef,
  useState,
  type ReactNode,
  type DragEvent,
  type MouseEvent,
} from "react";

import { cn, Popover, PopoverTrigger, PopoverContent } from "../../ui/index.ts";
import { useIsNarrowDetail } from "../tasks/use-task-detail-layout.ts";
import { DocumentRowMenu } from "./document-row-menu.tsx";
import {
  computeDocumentDropTarget,
  computeDocumentMovePayload,
  computeMoveIntoParentPayload,
  type DocumentDropTarget,
} from "./document-tree-dnd.ts";
import type { DocumentTreeNode } from "./document-tree-model.ts";
import { DocumentTreeRow } from "./document-tree-row.tsx";

// Left Document tree column (Decision 0077, DeskWorkspaceDocuments): 240px wide,
// unlimited depth with 16px indent per level, drag-and-drop reorder/nesting, row context menu,
// and bottom `New Document` and `Trash` entries.

const DRAG_MIME_TYPE = "application/x-sigo-document-id";

export interface DocumentTreeProps {
  readonly unread?: ReadonlySet<string>;
  readonly nodes: readonly DocumentTreeNode[];
  readonly activeDocuments: readonly WorkspaceDocumentListItem[];
  readonly selectedDocumentId: string | null;
  readonly trashOpen: boolean;
  readonly canMutate: boolean;
  readonly offlineNote?: string | null | undefined;
  readonly onSelectDocument: (document: WorkspaceDocumentListItem) => void;
  readonly onToggleExpand: (documentId: string) => void;
  readonly onCreateRoot: () => void;
  readonly onAddChild: (parent: WorkspaceDocumentListItem) => void;
  readonly onMoveDocument: (input: MoveDocumentInput) => void;
  readonly onRenameDocument: (document: WorkspaceDocumentListItem) => void;
  readonly onOpenMoveDialog: (document: WorkspaceDocumentListItem) => void;
  readonly onCopyDocumentLink: (document: WorkspaceDocumentListItem) => void;
  readonly onOpenIconDialog: (document: WorkspaceDocumentListItem) => void;
  readonly isDocumentAvailableOffline?:
    | ((document: WorkspaceDocumentListItem) => boolean)
    | undefined;
  readonly onToggleDocumentAvailableOffline?:
    | ((document: WorkspaceDocumentListItem) => void)
    | undefined;
  readonly onDeleteDocument?: ((document: WorkspaceDocumentListItem) => void) | undefined;
  readonly onToggleTrash: () => void;
}

interface MenuState {
  readonly documentId: string;
  readonly anchor: { readonly x: number; readonly y: number };
}

export function DocumentTree({
  unread,
  nodes,
  activeDocuments,
  selectedDocumentId,
  trashOpen,
  canMutate,
  offlineNote,
  onSelectDocument,
  onToggleExpand,
  onCreateRoot,
  onAddChild,
  onMoveDocument,
  onRenameDocument,
  onOpenMoveDialog,
  onCopyDocumentLink,
  onOpenIconDialog,
  isDocumentAvailableOffline,
  onToggleDocumentAvailableOffline,
  onDeleteDocument,
  onToggleTrash,
}: DocumentTreeProps) {
  const [dragSourceId, setDragSourceId] = useState<string | null>(null);
  const [dropTarget, setDropTarget] = useState<DocumentDropTarget | null>(null);
  const [rootDropActive, setRootDropActive] = useState(false);
  const [menuState, setMenuState] = useState<MenuState | null>(null);

  const menuDocument = menuState
    ? (activeDocuments.find((doc) => doc.id === menuState.documentId) ?? null)
    : null;

  function clearDragState() {
    setDragSourceId(null);
    setDropTarget(null);
    setRootDropActive(false);
  }

  function resolveDraggedId(event: DragEvent): string | null {
    if (dragSourceId) return dragSourceId;
    const fromTransfer =
      event.dataTransfer.getData(DRAG_MIME_TYPE) || event.dataTransfer.getData("text/plain");
    return fromTransfer || null;
  }

  function handleDragStart(event: DragEvent<HTMLDivElement>, doc: WorkspaceDocumentListItem): void {
    if (!canMutate) return;
    setMenuState(null);
    setDragSourceId(doc.id);
    setDropTarget(null);
    setRootDropActive(false);
    event.dataTransfer.effectAllowed = "move";
    event.dataTransfer.setData(DRAG_MIME_TYPE, doc.id);
    event.dataTransfer.setData("text/plain", doc.id);
  }

  function handleRowDragOver(
    event: DragEvent<HTMLDivElement>,
    target: WorkspaceDocumentListItem,
  ): void {
    if (!canMutate) return;
    const sourceId = resolveDraggedId(event);
    if (!sourceId) return;
    event.preventDefault();
    event.stopPropagation();
    const rect = event.currentTarget.getBoundingClientRect();
    const ratio = rect.height > 0 ? (event.clientY - rect.top) / rect.height : 0.5;
    const next = computeDocumentDropTarget(activeDocuments, sourceId, target.id, ratio);
    event.dataTransfer.dropEffect = next.invalid ? "none" : "move";
    setRootDropActive(false);
    setDropTarget((prev) =>
      prev &&
      prev.targetId === next.targetId &&
      prev.position === next.position &&
      prev.invalid === next.invalid
        ? prev
        : next,
    );
  }

  function handleRowDragLeave(
    event: DragEvent<HTMLDivElement>,
    target: WorkspaceDocumentListItem,
  ): void {
    if (event.currentTarget.contains(event.relatedTarget as Node | null)) return;
    setDropTarget((prev) => (prev?.targetId === target.id ? null : prev));
  }

  function handleRowDrop(
    event: DragEvent<HTMLDivElement>,
    target: WorkspaceDocumentListItem,
  ): void {
    event.preventDefault();
    event.stopPropagation();
    if (!canMutate) {
      clearDragState();
      return;
    }
    const sourceId = resolveDraggedId(event);
    if (!sourceId) {
      clearDragState();
      return;
    }
    const rect = event.currentTarget.getBoundingClientRect();
    const ratio = rect.height > 0 ? (event.clientY - rect.top) / rect.height : 0.5;
    const resolved = computeDocumentDropTarget(activeDocuments, sourceId, target.id, ratio);
    clearDragState();
    if (resolved.invalid) return;
    const movePayload = computeDocumentMovePayload(
      activeDocuments,
      sourceId,
      resolved.targetId,
      resolved.position,
    );
    if (movePayload) {
      onMoveDocument(movePayload);
    }
  }

  function handleTreeDragOver(event: DragEvent<HTMLDivElement>): void {
    if (!canMutate) return;
    const sourceId = resolveDraggedId(event);
    if (!sourceId) return;
    event.preventDefault();
    event.dataTransfer.dropEffect = "move";
    setDropTarget(null);
    setRootDropActive(true);
  }

  function handleTreeDrop(event: DragEvent<HTMLDivElement>): void {
    event.preventDefault();
    if (!canMutate) {
      clearDragState();
      return;
    }
    const sourceId = resolveDraggedId(event);
    clearDragState();
    if (!sourceId) return;
    const movePayload = computeMoveIntoParentPayload(activeDocuments, sourceId, null);
    if (movePayload) {
      onMoveDocument(movePayload);
    }
  }

  function handleOpenMenu(
    doc: WorkspaceDocumentListItem,
    anchor: { readonly x: number; readonly y: number },
  ): void {
    setMenuState((prev) => (prev?.documentId === doc.id ? null : { documentId: doc.id, anchor }));
  }

  function handleRowContextMenu(event: MouseEvent, doc: WorkspaceDocumentListItem): void {
    event.preventDefault();
    setMenuState({ documentId: doc.id, anchor: { x: event.clientX, y: event.clientY } });
  }

  return (
    <nav
      aria-label="Documents"
      data-slot="document-tree-rail"
      className="flex w-60 flex-none flex-col border-r border-line-hair p-2"
    >
      <div className="flex h-7 flex-none items-center px-2 text-label font-semibold text-fg-subtle">
        Documents
      </div>
      <div
        role="tree"
        aria-label="Document tree"
        data-root-drop-active={rootDropActive ? "true" : undefined}
        onDragOver={handleTreeDragOver}
        onDragLeave={(event) => {
          if (!event.currentTarget.contains(event.relatedTarget as Node | null)) {
            setRootDropActive(false);
          }
        }}
        onDrop={handleTreeDrop}
        className={cn(
          "thin-scroll flex min-h-0 flex-1 flex-col gap-0.5 overflow-y-auto rounded-inner",
          rootDropActive && "ring-1 ring-accent/50 ring-inset",
        )}
      >
        {nodes.map((node) => {
          const isDropRow = dropTarget?.targetId === node.document.id;
          return (
            <DocumentTreeRow
              unread={unread?.has(node.document.id) ?? false}
              key={node.document.id}
              node={node}
              selected={!trashOpen && node.document.id === selectedDocumentId}
              menuOpen={menuDocument?.id === node.document.id}
              canMutate={canMutate}
              isDragging={dragSourceId === node.document.id}
              dropPosition={isDropRow ? dropTarget.position : null}
              dropInvalid={isDropRow ? dropTarget.invalid : false}
              onSelect={onSelectDocument}
              onToggleExpand={onToggleExpand}
              onAddChild={onAddChild}
              onOpenMenu={handleOpenMenu}
              onContextMenu={handleRowContextMenu}
              onDragStart={handleDragStart}
              onDragOver={handleRowDragOver}
              onDragLeave={handleRowDragLeave}
              onDrop={handleRowDrop}
              onDragEnd={clearDragState}
            />
          );
        })}
      </div>

      {menuDocument && menuState && (
        <DocumentRowMenu
          document={menuDocument}
          open={true}
          anchor={menuState.anchor}
          canMutate={canMutate}
          availableOffline={isDocumentAvailableOffline?.(menuDocument) ?? false}
          onToggleAvailableOffline={
            onToggleDocumentAvailableOffline
              ? () => onToggleDocumentAvailableOffline(menuDocument)
              : undefined
          }
          onDelete={onDeleteDocument ? () => onDeleteDocument(menuDocument) : undefined}
          onRename={() => onRenameDocument(menuDocument)}
          onAddChild={() => onAddChild(menuDocument)}
          onMoveTo={() => onOpenMoveDialog(menuDocument)}
          onCopyLink={() => onCopyDocumentLink(menuDocument)}
          onSetIcon={() => onOpenIconDialog(menuDocument)}
          onClose={() => setMenuState(null)}
        />
      )}

      {offlineNote && (
        <p
          data-slot="document-tree-offline-note"
          className="m-0 mb-1.5 flex-none p-2 text-label text-fg-subtle"
        >
          {offlineNote}
        </p>
      )}

      {canMutate && (
        <button
          type="button"
          data-slot="document-tree-new"
          onClick={onCreateRoot}
          className="flex h-7.5 flex-none cursor-pointer items-center gap-2 rounded-inner border-0 bg-transparent px-2 text-left text-body text-fg-muted outline-none hover:bg-fill-hover hover:text-fg focus-visible:ring-2 focus-visible:ring-line-focus"
        >
          <Plus aria-hidden="true" className="size-3.5" strokeWidth={1.6} />
          <span>New Document</span>
        </button>
      )}
      <button
        type="button"
        aria-pressed={trashOpen}
        data-slot="document-tree-trash"
        onClick={onToggleTrash}
        className={cn(
          "flex h-7.5 flex-none cursor-pointer items-center gap-2 rounded-inner border-0 px-2 text-left text-body outline-none focus-visible:ring-2 focus-visible:ring-line-focus",
          trashOpen
            ? "bg-fill-selected font-medium text-fg"
            : "bg-transparent text-fg-muted hover:bg-fill-hover hover:text-fg",
        )}
      >
        <Trash2 aria-hidden="true" className="size-3.5" strokeWidth={1.4} />
        <span>Trash</span>
      </button>
    </nav>
  );
}

export const DocumentTreeButton = createContext<ReactNode>(null);

/** The editor keeps its full width when the tree no longer fits beside it. */
export function DocumentsLayout({
  documentId,
  children,
  ...tree
}: DocumentTreeProps & {
  documentId: string | undefined;
  children: ReactNode;
}) {
  const container = useRef<HTMLDivElement>(null);
  const narrow = useIsNarrowDetail(container, undefined);
  const [open, setOpen] = useState(false);
  const overlay = narrow && documentId;
  const button = overlay && (
    <Popover key={documentId} open={open} onOpenChange={setOpen}>
      <PopoverTrigger asChild>
        <button
          type="button"
          className="flex h-7 shrink-0 cursor-pointer items-center gap-1.5 rounded-capsule px-2 text-label text-fg-muted hover:bg-fill-hover"
        >
          <List aria-hidden className="size-3.5" /> All Documents
        </button>
      </PopoverTrigger>
      <PopoverContent
        align="start"
        aria-label="All Documents"
        className="flex h-(--radix-popover-content-available-height) w-60 p-0"
      >
        <DocumentTree
          {...tree}
          onSelectDocument={(item) => {
            setOpen(false);
            tree.onSelectDocument(item);
          }}
          onCreateRoot={() => {
            setOpen(false);
            tree.onCreateRoot();
          }}
          onAddChild={(item) => {
            setOpen(false);
            tree.onAddChild(item);
          }}
          onToggleTrash={() => {
            setOpen(false);
            tree.onToggleTrash();
          }}
        />
      </PopoverContent>
    </Popover>
  );
  return (
    <div
      ref={container}
      data-slot="workspace-documents-view"
      className="relative flex min-h-0 min-w-0 flex-1"
    >
      {!overlay && <DocumentTree {...tree} />}
      <DocumentTreeButton value={button || null}>{children}</DocumentTreeButton>
    </div>
  );
}

import type { WorkspaceDocumentListItem } from "@sigo/documents/contract";
import { Plus, Trash2 } from "lucide-react";

import { cn } from "../../ui/index.ts";
import type { DocumentTreeNode } from "./document-tree-model.ts";
import { DocumentTreeRow } from "./document-tree-row.tsx";

// Left Document tree column (Decision 0077, DeskWorkspaceDocuments): 240px wide, always visible,
// unlimited depth with 16px indent per level, bottom `New Document` and `Trash` entries.

export interface DocumentTreeProps {
  readonly nodes: readonly DocumentTreeNode[];
  readonly selectedDocumentId: string | null;
  readonly trashOpen: boolean;
  readonly canMutate: boolean;
  readonly offlineNote?: string | null | undefined;
  readonly onSelectDocument: (document: WorkspaceDocumentListItem) => void;
  readonly onToggleExpand: (documentId: string) => void;
  readonly onCreateRoot: () => void;
  readonly onAddChild: (parent: WorkspaceDocumentListItem) => void;
  readonly onToggleTrash: () => void;
}

export function DocumentTree({
  nodes,
  selectedDocumentId,
  trashOpen,
  canMutate,
  offlineNote,
  onSelectDocument,
  onToggleExpand,
  onCreateRoot,
  onAddChild,
  onToggleTrash,
}: DocumentTreeProps) {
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
        className="thin-scroll flex min-h-0 flex-1 flex-col gap-0.5 overflow-y-auto"
      >
        {nodes.map((node) => (
          <DocumentTreeRow
            key={node.document.id}
            node={node}
            selected={!trashOpen && node.document.id === selectedDocumentId}
            canMutate={canMutate}
            onSelect={onSelectDocument}
            onToggleExpand={onToggleExpand}
            onAddChild={onAddChild}
          />
        ))}
      </div>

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

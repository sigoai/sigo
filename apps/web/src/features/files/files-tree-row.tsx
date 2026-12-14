import { splitHighlightSegments, type FilesTreeModel, type FilesTreeRow } from "@sigo/files/client";
import type { FilesChangeStatus } from "@sigo/files/contract";
import { useFilesTreeRow } from "@sigo/files/headless";
import { memo, type DragEvent, type MouseEvent, type RefObject } from "react";

// Virtualized WAI-ARIA tree row (ADR-0039, Decision 0081, DeskFiles board): flattened visible row
// with roving focus, change marks, agent-write dots, and drag/context-menu hooks.

export const ROW_STRIDE = 29;
const INDENT_BASE = 8;
const INDENT_STEP = 16;

const CHANGE_MARK: Readonly<
  Record<FilesChangeStatus, { readonly letter: string; readonly label: string }>
> = {
  added: { letter: "A", label: "Added" },
  modified: { letter: "M", label: "Modified" },
  deleted: { letter: "D", label: "Deleted" },
};

export interface FilesTreeContextMenuRequest {
  readonly entry: Extract<FilesTreeRow, { kind: "entry" }>["entry"];
  readonly x: number;
  readonly y: number;
}

export interface FilesTreeViewProps {
  readonly model: FilesTreeModel;
  readonly offline?: boolean | undefined;
  readonly treeRef?: RefObject<HTMLDivElement | null> | undefined;
  readonly onActivateFile?: ((path: string) => void) | undefined;
  readonly onOpenAsPane?: ((path: string) => void) | undefined;
  readonly onHoverFile?: ((path: string | null) => void) | undefined;
  readonly onContextMenuEntry?: ((request: FilesTreeContextMenuRequest) => void) | undefined;
  readonly onCopyPathShortcut?: ((path: string) => void) | undefined;
  readonly onDragStartFile?:
    | ((
        entry: Extract<FilesTreeRow, { kind: "entry" }>["entry"],
        event: DragEvent<HTMLDivElement>,
      ) => void)
    | undefined;
  readonly onDragEndFile?: (() => void) | undefined;
  readonly peekOpen?: boolean | undefined;
  readonly peekPath?: string | null | undefined;
  readonly onTogglePeekFile?: ((path: string) => void) | undefined;
  readonly onOpenFilter?: (() => void) | undefined;
  readonly onCloseFilter?: (() => void) | undefined;
}

function skeletonVariant(width: number): "sm" | "md" | "lg" {
  if (width >= 120) return "lg";
  if (width >= 90) return "md";
  return "sm";
}

function ChevronIcon({ expanded }: { readonly expanded: boolean }) {
  return (
    <svg
      width={12}
      height={12}
      viewBox="0 0 16 16"
      fill="none"
      stroke="currentColor"
      strokeWidth={1.6}
      strokeLinecap="round"
      strokeLinejoin="round"
      aria-hidden="true"
      className="files-tree-chevron"
      data-expanded={expanded || undefined}
    >
      <path d="M6 4l4 4-4 4" />
    </svg>
  );
}

function FolderIcon({ quiet }: { readonly quiet: boolean }) {
  return (
    <svg
      width={15}
      height={15}
      viewBox="0 0 16 16"
      fill="none"
      stroke="currentColor"
      strokeWidth={1.25}
      strokeLinejoin="round"
      aria-hidden="true"
      className="files-tree-icon"
      data-quiet={quiet || undefined}
    >
      <path d="M2 4.5a1 1 0 011-1h3l1.5 1.5H13a1 1 0 011 1V12a1 1 0 01-1 1H3a1 1 0 01-1-1z" />
    </svg>
  );
}

function FileIcon({ quiet, isSymlink }: { readonly quiet: boolean; readonly isSymlink: boolean }) {
  return (
    <svg
      width={15}
      height={15}
      viewBox="0 0 16 16"
      fill="none"
      stroke="currentColor"
      strokeWidth={1.25}
      strokeLinejoin="round"
      aria-hidden="true"
      className="files-tree-icon"
      data-quiet={quiet || undefined}
    >
      <path d="M4 2.5h5l3 3V13a.5.5 0 01-.5.5h-7A.5.5 0 014 13z" />
      <path d="M9 2.5v3h3" />
      {isSymlink && <path d="M6.2 10.5l3.2-3.2M7.4 7.3h2v2" strokeLinecap="round" />}
    </svg>
  );
}

// Virtualizer and keyboard updates can rebuild the list without changing its row inputs.
export const FilesTreeRowItem = memo(function FilesTreeRowItem({
  model,
  rowKey,
  fallbackTabbable,
  top,
  offline,
  onClickEntry,
  onDoubleClickEntry,
  onFocusEntry,
  onHoverEntry,
  onContextMenuEntry,
  onDragStartEntry,
  onDragEndEntry,
}: {
  readonly model: FilesTreeModel;
  readonly rowKey: string;
  readonly fallbackTabbable: boolean;
  readonly top: number;
  readonly offline: boolean;
  readonly onClickEntry: (row: Extract<FilesTreeRow, { kind: "entry" }>) => void;
  readonly onDoubleClickEntry: (row: Extract<FilesTreeRow, { kind: "entry" }>) => void;
  readonly onFocusEntry: (path: string) => void;
  readonly onHoverEntry: (path: string | null) => void;
  readonly onContextMenuEntry?:
    | ((
        entry: Extract<FilesTreeRow, { kind: "entry" }>["entry"],
        event: MouseEvent<HTMLDivElement>,
      ) => void)
    | undefined;
  readonly onDragStartEntry?:
    | ((
        entry: Extract<FilesTreeRow, { kind: "entry" }>["entry"],
        event: DragEvent<HTMLDivElement>,
      ) => void)
    | undefined;
  readonly onDragEndEntry?: (() => void) | undefined;
}) {
  const row = useFilesTreeRow(model, rowKey);
  if (!row) return null;
  const tabbable = row.kind === "entry" && (row.focused || fallbackTabbable);
  const paddingLeft = INDENT_BASE + (row.level - 1) * INDENT_STEP;

  if (row.kind === "skeleton") {
    return (
      <div
        role="treeitem"
        aria-level={row.level}
        aria-selected={false}
        aria-busy="true"
        aria-label="Loading folder"
        className="files-tree-row files-tree-row-skeleton"
        style={{ top, paddingLeft }}
      >
        <span aria-hidden="true" className="files-tree-spacer" />
        <span
          aria-hidden="true"
          className="files-skeleton-bar"
          data-size={skeletonVariant(row.width)}
        />
      </div>
    );
  }

  if (row.kind === "truncated") {
    const noticeText =
      row.reason === "search" && row.total !== undefined
        ? `Showing first ${row.count.toLocaleString("en-US")} of ${row.total.toLocaleString("en-US")} matches`
        : `Showing first ${row.count.toLocaleString("en-US")} entries`;
    return (
      <div
        role="treeitem"
        aria-level={row.level}
        aria-selected={false}
        className="files-tree-row files-tree-row-notice"
        style={{ top, paddingLeft }}
      >
        <span aria-hidden="true" className="files-tree-spacer" />
        <span className="files-tree-notice-text">{noticeText}</span>
      </div>
    );
  }

  if (row.kind === "error") {
    return (
      <div
        role="treeitem"
        aria-level={row.level}
        aria-selected={false}
        className="files-tree-row files-tree-row-notice"
        style={{ top, paddingLeft }}
      >
        <span aria-hidden="true" className="files-tree-spacer" />
        <span className="files-tree-notice-text">{row.message}</span>
      </div>
    );
  }

  const { entry } = row;
  const isDir = entry.kind === "dir";
  const isSymlink = entry.kind === "symlink";
  const quiet = Boolean(entry.ignored) || offline;
  const selected = !offline && row.selected;
  const fileChange = !isDir && row.changeStatus ? CHANGE_MARK[row.changeStatus] : undefined;
  const showAgentWriteDot = !isDir && !offline && Boolean(row.agentWrite);
  const showCollapsedDirDot = isDir && Boolean(row.containsChanges) && !row.expanded;
  const showExpandedDirHint = isDir && Boolean(row.containsChanges) && row.expanded;

  const nameSegments =
    row.matchSpans && row.matchSpans.length > 0
      ? splitHighlightSegments(entry.name, row.matchSpans)
      : null;

  return (
    <div
      role="treeitem"
      aria-level={row.level}
      aria-selected={selected}
      aria-expanded={isDir ? row.expanded : undefined}
      tabIndex={tabbable ? 0 : -1}
      data-files-path={entry.path}
      data-files-kind={entry.kind}
      data-selected={selected || undefined}
      data-quiet={quiet || undefined}
      data-change={row.changeStatus}
      className="files-tree-row"
      style={{ top, paddingLeft }}
      draggable={!isDir && !offline && Boolean(onDragStartEntry)}
      onClick={() => onClickEntry(row)}
      onDoubleClick={isDir || offline ? undefined : () => onDoubleClickEntry(row)}
      onFocus={() => onFocusEntry(entry.path)}
      onPointerEnter={isDir || offline ? undefined : () => onHoverEntry(entry.path)}
      onPointerLeave={isDir || offline ? undefined : () => onHoverEntry(null)}
      onContextMenu={
        onContextMenuEntry
          ? (event) => {
              event.preventDefault();
              onContextMenuEntry(entry, event);
            }
          : undefined
      }
      onDragStart={
        !isDir && !offline && onDragStartEntry
          ? (event) => onDragStartEntry(entry, event)
          : undefined
      }
      onDragEnd={!isDir && !offline ? onDragEndEntry : undefined}
    >
      {isDir ? (
        <>
          <ChevronIcon expanded={row.expanded} />
          <FolderIcon quiet={quiet} />
        </>
      ) : (
        <>
          <span aria-hidden="true" className="files-tree-spacer" />
          <FileIcon quiet={quiet} isSymlink={isSymlink} />
        </>
      )}
      <span
        className="files-tree-name"
        data-kind={entry.kind}
        data-selected={selected || undefined}
        data-change={row.changeStatus}
        data-quiet={quiet || undefined}
      >
        {nameSegments
          ? nameSegments.map((segment) =>
              segment.hit ? (
                <span key={segment.offset} className="files-tree-hit" data-files-hit="true">
                  {segment.text}
                </span>
              ) : (
                <span key={segment.offset}>{segment.text}</span>
              ),
            )
          : entry.name}
      </span>
      {isSymlink && (
        <span className="files-tree-symlink-tag" aria-label="Symbolic link">
          link
        </span>
      )}
      {showAgentWriteDot && (
        <span
          role="img"
          aria-label="An agent is writing this file"
          className="files-tree-live-dot"
          data-slot="files-live-dot"
        />
      )}
      {fileChange && (
        <span
          role="img"
          aria-label={fileChange.label}
          className="files-tree-mark"
          data-change={row.changeStatus}
          data-quiet={quiet || undefined}
        >
          {fileChange.letter}
        </span>
      )}
      {showCollapsedDirDot && (
        <span
          role="img"
          aria-label="Contains changes"
          className="files-tree-mark"
          data-change="dir"
          data-quiet={quiet || undefined}
        >
          {"\u2022"}
        </span>
      )}
      {showExpandedDirHint && <span className="sr-only">Contains changes</span>}
    </div>
  );
});

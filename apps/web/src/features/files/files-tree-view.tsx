import {
  splitHighlightSegments,
  type FilesTreeModel,
  type FilesTreeRow,
  type FilesTreeSnapshot,
} from "@sigo/files/client";
import type { FilesChangeStatus } from "@sigo/files/contract";
import { useVirtualizer } from "@tanstack/react-virtual";
import {
  useEffect,
  useLayoutEffect,
  useRef,
  type DragEvent,
  type KeyboardEvent,
  type MouseEvent,
  type RefObject,
} from "react";

// Virtualized WAI-ARIA tree renderer for the Files rail (ADR-0039, Decision 0081, DeskFiles board):
// renders flattened visible rows from `FilesTreeModel` via `@tanstack/react-virtual` (28px rows + 1px gap),
// handles roving focus, Arrow/Home/End/Enter/Space/type-ahead keyboard navigation, and preserves per-root scroll anchor.

const ROW_STRIDE = 29;
const INDENT_BASE = 8;
const INDENT_STEP = 16;
const TYPEAHEAD_RESET_MS = 500;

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
  readonly snapshot: FilesTreeSnapshot;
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

function FilesTreeRowItem({
  row,
  tabbable,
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
  readonly row: FilesTreeRow;
  readonly tabbable: boolean;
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
}

export function FilesTreeView({
  model,
  snapshot,
  offline: offlineProp,
  treeRef,
  onActivateFile,
  onOpenAsPane,
  onHoverFile,
  onContextMenuEntry,
  onCopyPathShortcut,
  onDragStartFile,
  onDragEndFile,
  peekOpen = false,
  peekPath = null,
  onTogglePeekFile,
  onOpenFilter,
  onCloseFilter,
}: FilesTreeViewProps) {
  const offline = offlineProp ?? snapshot.offline;
  const scrollRef = useRef<HTMLDivElement>(null);
  const typeAheadBuffer = useRef("");
  const typeAheadTimer = useRef<ReturnType<typeof setTimeout> | undefined>(undefined);
  const lastRestoredKey = useRef<string | null>(null);
  const pendingDomFocus = useRef<string | null>(null);

  // TanStack Virtual returns functions that are unsafe to memoize; this component does not pass them to memoized children.
  // oxlint-disable-next-line react-hooks-js/incompatible-library, react/incompatible-library -- TanStack Virtual useVirtualizer returns non-memoizable helpers and is not passed to memoized children
  const virtualizer = useVirtualizer({
    count: snapshot.rows.length,
    getScrollElement: () => scrollRef.current,
    estimateSize: () => ROW_STRIDE,
    overscan: 8,
  });

  // Restore saved scroll anchor whenever the active Files root changes or filter closes.
  useLayoutEffect(() => {
    const container = scrollRef.current;
    const restoreKey = `${snapshot.activeRootKey ?? ""}:${snapshot.scrollRestoreVersion}`;
    if (!container || lastRestoredKey.current === restoreKey) return;
    lastRestoredKey.current = restoreKey;
    container.scrollTop = snapshot.scrollOffset;
  }, [snapshot.activeRootKey, snapshot.scrollRestoreVersion, snapshot.scrollOffset]);

  // Move DOM focus to the target treeitem after keyboard navigation updates focusedPath.
  useEffect(() => {
    const targetPath = pendingDomFocus.current;
    if (!targetPath || targetPath !== snapshot.focusedPath) return;
    pendingDomFocus.current = null;
    const container = scrollRef.current;
    if (!container) return;
    const item = container.querySelector<HTMLElement>(
      `[role="treeitem"][data-files-path="${CSS.escape(targetPath)}"]`,
    );
    item?.focus({ preventScroll: true });
  }, [snapshot.focusedPath, snapshot.rows]);

  useEffect(() => {
    return () => {
      if (typeAheadTimer.current !== undefined) clearTimeout(typeAheadTimer.current);
    };
  }, []);

  function focusPathAndReveal(path: string | null, followPeek = false): void {
    if (!path) return;
    pendingDomFocus.current = path;
    const currentRows = model.getSnapshot().rows;
    const index = currentRows.findIndex((row) => row.kind === "entry" && row.entry.path === path);
    if (index >= 0) {
      virtualizer.scrollToIndex(index, { align: "auto" });
      if (followPeek && peekOpen) {
        const targetRow = currentRows[index];
        if (targetRow && targetRow.kind === "entry" && targetRow.entry.kind !== "dir") {
          model.select(path);
          onActivateFile?.(path);
        }
      }
    }
    const container = scrollRef.current;
    const immediate = container?.querySelector<HTMLElement>(
      `[role="treeitem"][data-files-path="${CSS.escape(path)}"]`,
    );
    if (immediate) {
      pendingDomFocus.current = null;
      immediate.focus({ preventScroll: true });
    }
  }

  function handleKeyDown(event: KeyboardEvent<HTMLDivElement>): void {
    if (
      event.altKey &&
      (event.metaKey || event.ctrlKey) &&
      !event.shiftKey &&
      event.key.toLowerCase() === "c"
    ) {
      const currentPath = snapshot.focusedPath;
      if (currentPath && onCopyPathShortcut) {
        event.preventDefault();
        event.stopPropagation();
        onCopyPathShortcut(currentPath);
      }
      return;
    }

    if (
      event.key === "ContextMenu" ||
      (event.shiftKey && event.key === "F10" && !event.metaKey && !event.ctrlKey && !event.altKey)
    ) {
      const currentPath = snapshot.focusedPath;
      if (!currentPath || !onContextMenuEntry) return;
      const row = snapshot.rows.find(
        (candidate): candidate is Extract<FilesTreeRow, { kind: "entry" }> =>
          candidate.kind === "entry" && candidate.entry.path === currentPath,
      );
      if (!row) return;
      event.preventDefault();
      event.stopPropagation();
      const itemEl = scrollRef.current?.querySelector<HTMLElement>(
        `[role="treeitem"][data-files-path="${CSS.escape(currentPath)}"]`,
      );
      const rect = itemEl?.getBoundingClientRect();
      onContextMenuEntry({
        entry: row.entry,
        x: rect ? Math.round(rect.left + 24) : 16,
        y: rect ? Math.round(rect.bottom) : 16,
      });
      return;
    }

    if (event.metaKey || event.ctrlKey || event.altKey) return;
    switch (event.key) {
      case "/":
        event.preventDefault();
        onOpenFilter?.();
        return;
      case "Escape":
        if (snapshot.filterOpen) {
          event.preventDefault();
          event.stopPropagation();
          onCloseFilter?.();
        }
        return;
      case "ArrowDown":
        event.preventDefault();
        focusPathAndReveal(model.moveFocus("next"), true);
        return;
      case "ArrowUp":
        event.preventDefault();
        focusPathAndReveal(model.moveFocus("prev"), true);
        return;
      case "Home":
        event.preventDefault();
        focusPathAndReveal(model.moveFocus("first"), true);
        return;
      case "End":
        event.preventDefault();
        focusPathAndReveal(model.moveFocus("last"), true);
        return;
      case "ArrowRight": {
        event.preventDefault();
        const outcome = model.handleRightArrow();
        if (outcome.action === "focus-child") focusPathAndReveal(outcome.path, true);
        return;
      }
      case "ArrowLeft": {
        event.preventDefault();
        const outcome = model.handleLeftArrow();
        if (outcome.action === "focus-parent") focusPathAndReveal(outcome.path, true);
        return;
      }
      case "Enter":
      case " ": {
        event.preventDefault();
        const currentPath = snapshot.focusedPath;
        if (!currentPath) return;
        const row = snapshot.rows.find(
          (candidate): candidate is Extract<FilesTreeRow, { kind: "entry" }> =>
            candidate.kind === "entry" && candidate.entry.path === currentPath,
        );
        if (!row) return;
        if (row.entry.kind === "dir") {
          model.toggleExpanded(row.entry.path);
        } else if (offline) {
          onActivateFile?.(row.entry.path);
        } else if (event.key === "Enter" && onOpenAsPane) {
          model.select(row.entry.path);
          onOpenAsPane(row.entry.path);
        } else if (event.key === " " && peekOpen && peekPath === row.entry.path) {
          onTogglePeekFile?.(row.entry.path);
        } else {
          model.select(row.entry.path);
          onActivateFile?.(row.entry.path);
        }
        return;
      }
      default: {
        if (event.key.length === 1 && /\S/.test(event.key)) {
          event.preventDefault();
          typeAheadBuffer.current += event.key;
          if (typeAheadTimer.current !== undefined) clearTimeout(typeAheadTimer.current);
          typeAheadTimer.current = setTimeout(() => {
            typeAheadBuffer.current = "";
            typeAheadTimer.current = undefined;
          }, TYPEAHEAD_RESET_MS);
          const matched = model.typeAhead(typeAheadBuffer.current);
          if (matched) focusPathAndReveal(matched);
        }
      }
    }
  }

  function handleClickEntry(row: Extract<FilesTreeRow, { kind: "entry" }>): void {
    model.focus(row.entry.path);
    if (row.entry.kind === "dir") {
      model.toggleExpanded(row.entry.path);
    } else if (offline) {
      onActivateFile?.(row.entry.path);
    } else {
      model.select(row.entry.path);
      onActivateFile?.(row.entry.path);
    }
  }

  function handleDoubleClickEntry(row: Extract<FilesTreeRow, { kind: "entry" }>): void {
    if (row.entry.kind === "dir" || offline || !onOpenAsPane) return;
    model.focus(row.entry.path);
    model.select(row.entry.path);
    onOpenAsPane(row.entry.path);
  }

  const firstEntryPath = snapshot.rows.find(
    (row): row is Extract<FilesTreeRow, { kind: "entry" }> => row.kind === "entry",
  )?.entry.path;
  const tabbablePath = snapshot.focusedPath ?? firstEntryPath ?? null;
  const rootLabel = snapshot.activeRoot?.name ?? "Files";

  const virtualItems = virtualizer.getVirtualItems();
  // Fallback in non-layout environments (jsdom) where ResizeObserver reports 0 height so rows still mount for unit tests.
  const renderedItems =
    virtualItems.length > 0
      ? virtualItems
      : snapshot.rows.slice(0, 60).map((_, index) => ({
          index,
          start: index * ROW_STRIDE,
          key: index,
        }));

  const isFilterEmpty =
    snapshot.filterOpen &&
    snapshot.filterQuery.trim().length > 0 &&
    !snapshot.filterLoading &&
    !snapshot.filterError &&
    snapshot.rows.length === 0;

  if (isFilterEmpty) {
    return (
      <div className="files-tree-scroll">
        <p role="status" className="files-tree-empty" data-slot="files-filter-empty">
          No matching files
        </p>
      </div>
    );
  }

  if (snapshot.changedOnly && !snapshot.rootLoading && snapshot.rows.length === 0) {
    const emptyMessage =
      snapshot.changes?.isGitRepo === false ? "Not a Git repository" : "No working-tree changes";
    return (
      <div className="files-tree-scroll">
        <p role="status" className="files-tree-empty" data-slot="files-changed-empty">
          {emptyMessage}
        </p>
      </div>
    );
  }

  return (
    <div
      ref={scrollRef}
      className="files-tree-scroll"
      onScroll={(event) => model.setScrollOffset(event.currentTarget.scrollTop)}
    >
      <div
        ref={treeRef}
        role="tree"
        aria-label={`${rootLabel} files`}
        data-offline={offline || undefined}
        className="files-tree-canvas"
        style={{ height: Math.max(virtualizer.getTotalSize(), renderedItems.length * ROW_STRIDE) }}
        onKeyDown={handleKeyDown}
      >
        {renderedItems.map((virtualRow) => {
          const row = snapshot.rows[virtualRow.index];
          if (!row) return null;
          const isTabbable = row.kind === "entry" && row.entry.path === tabbablePath;
          return (
            <FilesTreeRowItem
              key={row.key}
              row={row}
              tabbable={isTabbable}
              top={virtualRow.start}
              offline={offline}
              onClickEntry={handleClickEntry}
              onDoubleClickEntry={handleDoubleClickEntry}
              onFocusEntry={(path) => model.focus(path)}
              onHoverEntry={(path) => onHoverFile?.(path)}
              onContextMenuEntry={
                onContextMenuEntry
                  ? (entry, event) => {
                      model.focus(entry.path);
                      if (entry.kind !== "dir" && !offline) model.select(entry.path);
                      onContextMenuEntry({ entry, x: event.clientX, y: event.clientY });
                    }
                  : undefined
              }
              onDragStartEntry={onDragStartFile}
              onDragEndEntry={onDragEndFile}
            />
          );
        })}
      </div>
    </div>
  );
}

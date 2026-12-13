import type { FilesTreeModel, FilesTreeRow, FilesTreeStoreState } from "@sigo/files/client";
import { useFilesTreeState, useShallow } from "@sigo/files/headless";
import { useVirtualizer } from "@tanstack/react-virtual";
import {
  useEffect,
  useLayoutEffect,
  useRef,
  type DragEvent,
  type KeyboardEvent,
  type RefObject,
} from "react";

import { ROW_STRIDE } from "./files-tree-row.tsx";
import { FilesTreeRows } from "./files-tree-rows.tsx";

// Virtualized WAI-ARIA tree renderer for the Files rail (ADR-0039, Decision 0081, DeskFiles board):
// renders flattened visible rows from `FilesTreeModel` via `@tanstack/react-virtual` (28px rows + 1px gap),
// handles roving focus, Arrow/Home/End/Enter/Space/type-ahead keyboard navigation, and preserves per-root scroll anchor.

const TYPEAHEAD_RESET_MS = 500;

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

export function FilesTreeView({
  model,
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
  const snapshot = useFilesTreeState(
    model,
    useShallow((state: FilesTreeStoreState) => ({
      activeRootKey: state.activeRootKey,
      rootName: state.activeRoot?.name,
      offline: state.offline,
      scrollRestoreVersion: state.scrollRestoreVersion,
      focusedPath: state.focusedPath,
      filterOpen: state.filterOpen,
      filterQuery: state.filterQuery,
      filterLoading: state.filterLoading,
      filterError: state.filterError,
      changedOnly: state.changedOnly,
      rootLoading: state.rootLoading,
      isGitRepo: state.changes?.isGitRepo,
      rowKeys: state.rowKeys,
    })),
  );
  const offline = offlineProp ?? snapshot.offline;
  const scrollRef = useRef<HTMLDivElement>(null);
  const typeAheadBuffer = useRef("");
  const typeAheadTimer = useRef<ReturnType<typeof setTimeout> | undefined>(undefined);
  const lastRestoredKey = useRef<string | null>(null);
  const pendingDomFocus = useRef<string | null>(null);

  // TanStack Virtual returns functions that are unsafe to memoize; this component does not pass them to memoized children.
  // oxlint-disable-next-line react-hooks-js/incompatible-library, react/incompatible-library -- TanStack Virtual useVirtualizer returns non-memoizable helpers and is not passed to memoized children
  const virtualizer = useVirtualizer({
    count: snapshot.rowKeys.length,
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
    container.scrollTop = model.getSnapshot().scrollOffset;
  }, [model, snapshot.activeRootKey, snapshot.scrollRestoreVersion]);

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
  }, [snapshot.focusedPath, snapshot.rowKeys]);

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
      const row = model
        .getSnapshot()
        .rows.find(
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
        const row = model
          .getSnapshot()
          .rows.find(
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

  const fallbackTabbableKey =
    snapshot.focusedPath === null
      ? snapshot.rowKeys.find((key) => key.startsWith("entry:"))
      : undefined;
  const rootLabel = snapshot.rootName ?? "Files";

  const virtualItems = virtualizer.getVirtualItems();
  // Fallback in non-layout environments (jsdom) where ResizeObserver reports 0 height so rows still mount for unit tests.
  const renderedItems =
    virtualItems.length > 0
      ? virtualItems
      : snapshot.rowKeys.slice(0, 60).map((_, index) => ({
          index,
          start: index * ROW_STRIDE,
          key: index,
        }));

  const isFilterEmpty =
    snapshot.filterOpen &&
    snapshot.filterQuery.trim().length > 0 &&
    !snapshot.filterLoading &&
    !snapshot.filterError &&
    snapshot.rowKeys.length === 0;

  if (isFilterEmpty) {
    return (
      <div className="files-tree-scroll">
        <p role="status" className="files-tree-empty" data-slot="files-filter-empty">
          No matching files
        </p>
      </div>
    );
  }

  if (snapshot.changedOnly && !snapshot.rootLoading && snapshot.rowKeys.length === 0) {
    const emptyMessage =
      snapshot.isGitRepo === false ? "Not a Git repository" : "No working-tree changes";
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
        <FilesTreeRows
          model={model}
          rowKeys={snapshot.rowKeys}
          items={renderedItems}
          fallbackTabbableKey={fallbackTabbableKey}
          offline={offline}
          onActivateFile={onActivateFile}
          onOpenAsPane={onOpenAsPane}
          onHoverFile={onHoverFile}
          onContextMenuEntry={onContextMenuEntry}
          onDragStartFile={onDragStartFile}
          onDragEndFile={onDragEndFile}
        />
      </div>
    </div>
  );
}

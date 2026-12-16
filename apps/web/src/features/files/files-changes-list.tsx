import {
  formatFilesChangesSummary,
  type FilesTreeModel,
  type FilesTreeStoreState,
} from "@sigo/files/client";
import type { FilesChangeStatus } from "@sigo/files/contract";
import { useFilesTreeState, useShallow } from "@sigo/files/headless";
import { useVirtualizer } from "@tanstack/react-virtual";
import { useRef } from "react";

import { RailScrollArea, cn } from "../../ui/index.ts";
import type { FilesTreeContextMenuRequest } from "./files-tree-view.tsx";

// Changes view of the Files rail (DeskFiles `files=changed`): uncommitted changes relative to HEAD as one flat,
// virtualized list (44px rows + 1px gap), the file name over its folder with line counts flush right.

const ROW_STRIDE = 45;

const NAME_TONE: Readonly<Record<FilesChangeStatus, string>> = {
  added: "text-fg-diff-added",
  modified: "text-fg",
  deleted: "text-fg-diff-removed line-through",
};

export interface FilesChangesListProps {
  readonly model: FilesTreeModel;
  readonly onActivateFile: (path: string) => void;
  readonly onOpenAsPane?: ((path: string) => void) | undefined;
  readonly onContextMenuEntry?: ((request: FilesTreeContextMenuRequest) => void) | undefined;
  readonly onOpenFilter?: (() => void) | undefined;
}

export function FilesChangesList({
  model,
  onActivateFile,
  onOpenAsPane,
  onContextMenuEntry,
  onOpenFilter,
}: FilesChangesListProps) {
  const snapshot = useFilesTreeState(
    model,
    useShallow((state: FilesTreeStoreState) => ({
      changes: state.changes,
      rootLoading: state.rootLoading,
      offline: state.offline,
      selectedPath: state.selectedPath,
      agentWrites: state.agentWrites,
    })),
  );
  const scrollRef = useRef<HTMLDivElement>(null);
  const entries = snapshot.changes?.entries ?? [];

  // oxlint-disable-next-line react-hooks-js/incompatible-library, react/incompatible-library -- TanStack Virtual useVirtualizer returns non-memoizable helpers and is not passed to memoized children
  const virtualizer = useVirtualizer({
    count: entries.length,
    getScrollElement: () => scrollRef.current,
    estimateSize: () => ROW_STRIDE,
    overscan: 8,
  });

  if (!snapshot.changes || entries.length === 0) {
    if (snapshot.rootLoading) return <div className="files-tree-scroll" />;
    return (
      <div className="files-tree-scroll">
        <p role="status" className="files-tree-empty" data-slot="files-changed-empty">
          {snapshot.changes?.isGitRepo === false
            ? "Not a Git repository"
            : "No working-tree changes"}
        </p>
      </div>
    );
  }

  const summary = formatFilesChangesSummary(snapshot.changes.summary);
  const virtualItems = virtualizer.getVirtualItems();
  // Fallback in non-layout environments (jsdom) where ResizeObserver reports 0 height so rows still mount for unit tests.
  const items =
    virtualItems.length > 0
      ? virtualItems
      : entries.slice(0, 60).map((_, index) => ({ index, start: index * ROW_STRIDE }));

  return (
    <>
      <div
        className="flex h-7 flex-none items-center gap-2 px-3 text-body-sm text-fg-subtle"
        data-slot="files-changes-summary"
      >
        <span className="min-w-0 flex-1 truncate">{summary.text}</span>
        <span className="font-mono text-fg-diff-added tabular-nums">{summary.added}</span>
        <span className="font-mono text-fg-diff-removed tabular-nums">{summary.removed}</span>
      </div>
      <RailScrollArea
        className="files-rail-scroll"
        viewportProps={{ ref: scrollRef, className: "files-tree-scroll" }}
      >
        <ul
          aria-label="Changed files"
          className="relative m-0 list-none p-0"
          style={{ height: Math.max(virtualizer.getTotalSize(), items.length * ROW_STRIDE) }}
          onKeyDown={(event) => {
            if (event.key !== "/" || event.metaKey || event.ctrlKey || event.altKey) return;
            event.preventDefault();
            onOpenFilter?.();
          }}
        >
          {items.map((item) => {
            const change = entries[item.index];
            if (!change) return null;
            const slash = change.path.lastIndexOf("/");
            const selected = !snapshot.offline && snapshot.selectedPath === change.path;
            const select = () => {
              if (!snapshot.offline) model.select(change.path);
            };
            return (
              <li key={change.path} className="absolute inset-x-0" style={{ top: item.start }}>
                <button
                  type="button"
                  aria-current={selected || undefined}
                  data-files-path={change.path}
                  data-change={change.status}
                  className={cn(
                    "flex h-11 w-full cursor-pointer items-center gap-2 rounded-inner px-2 text-left focus-visible:outline-2 focus-visible:-outline-offset-2 focus-visible:outline-line-focus",
                    selected ? "bg-fill-selected" : "hover:bg-fill-hover",
                  )}
                  onClick={() => {
                    select();
                    onActivateFile(change.path);
                  }}
                  onDoubleClick={
                    onOpenAsPane && !snapshot.offline
                      ? () => {
                          select();
                          onOpenAsPane(change.path);
                        }
                      : undefined
                  }
                  onContextMenu={
                    onContextMenuEntry
                      ? (event) => {
                          event.preventDefault();
                          select();
                          onContextMenuEntry({
                            entry: {
                              name: change.path.slice(slash + 1),
                              path: change.path,
                              kind: "file",
                            },
                            x: event.clientX,
                            y: event.clientY,
                          });
                        }
                      : undefined
                  }
                >
                  <span className="flex min-w-0 flex-1 flex-col">
                    <span className="flex min-w-0 items-center gap-1.5">
                      <span
                        className={cn(
                          "truncate",
                          NAME_TONE[change.status],
                          selected && "font-medium",
                        )}
                      >
                        {change.path.slice(slash + 1)}
                      </span>
                      {snapshot.agentWrites.has(change.path) && (
                        <span
                          role="img"
                          aria-label="An agent is writing this file"
                          className="files-tree-live-dot"
                          data-slot="files-live-dot"
                        />
                      )}
                    </span>
                    <span className="truncate text-label text-fg-subtle">
                      {slash < 0 ? "Folder root" : change.path.slice(0, slash)}
                    </span>
                  </span>
                  {change.added !== null && (
                    <span className="flex-none font-mono text-body-sm text-fg-diff-added tabular-nums">
                      +{change.added}
                    </span>
                  )}
                  {change.removed !== null && (
                    <span className="flex-none font-mono text-body-sm text-fg-diff-removed tabular-nums">
                      {"−"}
                      {change.removed}
                    </span>
                  )}
                </button>
              </li>
            );
          })}
        </ul>
      </RailScrollArea>
    </>
  );
}

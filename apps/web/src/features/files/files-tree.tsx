import type { FilesTreeModel, FilesTreeRow } from "@sigo/files/client";
import type { FilesChangeStatus } from "@sigo/files/contract";
import { useFilesTreeState, useShallow } from "@sigo/files/headless";
import { useVirtualizer } from "@tanstack/react-virtual";
import { ChevronRight, File, Folder } from "lucide-react";
import { useEffect, useId, useRef, useState, type KeyboardEvent, type ReactNode } from "react";

import { useRem, useRemeasureOnRem } from "../../ui/hooks/use-rem.ts";
import { cn } from "../../ui/index.ts";
import { FileRowMenu } from "./file-row-menu.tsx";
import type { FileActions } from "./use-file-actions.ts";

/** One row, `h-7`, in rem. */
const ROW_REM = 1.75;
/** Letters typed within this time belong to one name. */
const TYPING_MS = 700;

const MARKS: Readonly<Record<FilesChangeStatus, { letter: string; label: string; name: string }>> =
  {
    added: { letter: "A", label: "Added", name: "text-fg-diff-added" },
    modified: { letter: "M", label: "Modified", name: "" },
    deleted: { letter: "D", label: "Deleted", name: "text-fg-diff-removed line-through" },
  };

type EntryRow = Extract<FilesTreeRow, { kind: "entry" }>;

const shownName = ({ entry }: EntryRow) => entry.chain?.join("/") ?? entry.name;

/** The name with the letters that the search found. */
function Name({ row }: { readonly row: EntryRow }): ReactNode {
  const name = shownName(row);
  if (!row.matchSpans?.length) return name;
  const parts: ReactNode[] = [];
  let at = 0;
  for (const [start, end] of row.matchSpans) {
    if (start > at) parts.push(name.slice(at, start));
    parts.push(
      <mark key={start} className="bg-transparent font-semibold text-fg">
        {name.slice(start, end)}
      </mark>,
    );
    at = end;
  }
  parts.push(name.slice(at));
  return parts;
}

function Entry({ row }: { readonly row: EntryRow }) {
  const folder = row.entry.kind === "dir";
  const mark = row.changeStatus && MARKS[row.changeStatus];
  const quiet = row.entry.ignored;
  const Icon = folder ? Folder : File;
  return (
    <>
      {folder ? (
        <ChevronRight
          aria-hidden="true"
          className={cn("size-3 flex-none text-fg-subtle", row.expanded && "rotate-90")}
        />
      ) : (
        <span className="w-3 flex-none" />
      )}
      <Icon
        aria-hidden="true"
        className={cn("size-3.5 flex-none", quiet ? "text-fg-subtle" : "text-fg-muted")}
      />
      <span
        className={cn(
          "min-w-0 flex-1 truncate",
          folder && "text-fg-muted",
          quiet && "text-fg-subtle",
          mark?.name,
        )}
      >
        <Name row={row} />
      </span>
      {mark && (
        <span
          role="img"
          aria-label={mark.label}
          className={cn(
            "flex-none font-mono text-caption text-fg-muted",
            mark.name,
            "no-underline",
          )}
        >
          {mark.letter}
        </span>
      )}
      {!mark && row.containsChanges && !row.expanded && (
        <span
          role="img"
          aria-label="Contains changes"
          className="mr-1 size-1.5 flex-none rounded-capsule bg-fg-subtle"
        />
      )}
    </>
  );
}

function NoticeRow({ row }: { readonly row: Exclude<FilesTreeRow, EntryRow> }) {
  if (row.kind === "skeleton")
    return (
      <span
        aria-hidden="true"
        className="ml-5 h-2 rounded-capsule bg-fill-regular"
        style={{ width: row.width }}
      />
    );
  return (
    <span role={row.kind === "error" ? "alert" : "status"} className="truncate text-fg-subtle">
      {row.kind === "error"
        ? row.message
        : `Showing the first ${row.count.toLocaleString("en-US")}`}
    </span>
  );
}

/** The folder as a tree. The tree itself has the keyboard, so rows may leave the page while it scrolls. */
export function FilesTree({
  tree,
  label,
  actions,
}: {
  readonly tree: FilesTreeModel;
  readonly label: string;
  readonly actions: FileActions;
}) {
  const { rows, focusedPath, scrollRestoreVersion } = useFilesTreeState(
    tree,
    useShallow((state) => ({
      rows: state.rows,
      focusedPath: state.focusedPath,
      scrollRestoreVersion: state.scrollRestoreVersion,
    })),
  );
  const rem = useRem();
  const [scroller, setScroller] = useState<HTMLElement | null>(null);
  const id = useId();
  const typed = useRef({ text: "", at: 0 });
  // oxlint-disable-next-line react-hooks-js/incompatible-library, react/incompatible-library -- TanStack Virtual useVirtualizer returns non-memoizable helpers and is not passed to memoized children
  const virtualizer = useVirtualizer({
    count: rows.length,
    getScrollElement: () => scroller,
    estimateSize: () => ROW_REM * rem,
    getItemKey: (index) => rows[index]?.key ?? index,
    overscan: 12,
  });
  useRemeasureOnRem(virtualizer, rem);
  const focusedIndex = rows.findIndex(
    (row) => row.kind === "entry" && row.entry.path === focusedPath,
  );
  useEffect(() => {
    if (scroller) scroller.scrollTop = tree.getSnapshot().scrollOffset;
  }, [scroller, tree, scrollRestoreVersion]);
  const { scrollToIndex } = virtualizer;
  useEffect(() => {
    if (focusedIndex >= 0) scrollToIndex(focusedIndex);
    // oxlint-disable-next-line react-hooks/exhaustive-deps, react-hooks-js/exhaustive-deps -- Only a move of the focus scrolls, not a row that came or went above it.
  }, [focusedPath]);

  function press(row: EntryRow) {
    tree.select(row.entry.path);
    if (row.entry.kind === "dir") tree.toggleExpanded(row.entry.path);
    else actions.peek(row.entry.path);
  }

  function find(letter: string) {
    const now = performance.now();
    const text = now - typed.current.at < TYPING_MS ? typed.current.text + letter : letter;
    typed.current = { text, at: now };
    tree.typeAhead(text);
  }

  function onKeyDown(event: KeyboardEvent) {
    if (event.metaKey || event.ctrlKey || event.altKey || event.nativeEvent.isComposing) return;
    const row = rows[focusedIndex];
    const entry = row?.kind === "entry" ? row : undefined;
    const { key } = event;
    if (key === "ArrowDown") tree.moveFocus("next");
    else if (key === "ArrowUp") tree.moveFocus("prev");
    else if (key === "Home") tree.moveFocus("first");
    else if (key === "End") tree.moveFocus("last");
    else if (key === "ArrowRight") tree.handleRightArrow();
    else if (key === "ArrowLeft") tree.handleLeftArrow();
    else if (key === "Enter" && entry && entry.entry.kind !== "dir") actions.pin(entry.entry.path);
    else if ((key === " " || key === "Enter") && entry) press(entry);
    else if (key === "/") tree.openFilter();
    else if (key.length === 1 && key !== " ") {
      find(key);
      event.preventDefault();
      return;
    } else return;
    // Letters after a move start a new name.
    typed.current.text = "";
    event.preventDefault();
  }

  return (
    <div
      ref={setScroller}
      role="tree"
      aria-label={label}
      aria-activedescendant={focusedIndex >= 0 ? `${id}-${focusedIndex}` : undefined}
      tabIndex={0}
      className="group/tree min-h-0 flex-1 overflow-x-hidden overflow-y-auto px-2 pb-2 outline-none"
      onKeyDown={onKeyDown}
      onScroll={({ currentTarget }) => tree.setScrollOffset(currentTarget.scrollTop)}
    >
      <div role="presentation" className="relative" style={{ height: virtualizer.getTotalSize() }}>
        {virtualizer.getVirtualItems().map(({ key, index, start }) => {
          const row = rows[index];
          if (!row) return null;
          const place = { top: start, paddingInlineStart: 8 + (row.level - 1) * 16 };
          const className =
            "absolute inset-x-0 flex h-7 items-center gap-1.5 rounded-row pe-2 text-body select-none";
          if (row.kind !== "entry")
            return (
              <div key={key} className={className} style={place}>
                <NoticeRow row={row} />
              </div>
            );
          const { path, kind } = row.entry;
          const folder = kind === "dir";
          return (
            <FileRowMenu
              key={key}
              path={path}
              actions={actions}
              onPeek={folder ? undefined : () => actions.peek(path)}
              pinnable={!folder && row.changeStatus !== "deleted"}
            >
              <div
                id={`${id}-${index}`}
                role="treeitem"
                aria-level={row.level}
                aria-selected={row.selected}
                aria-expanded={folder ? row.expanded : undefined}
                title={path}
                data-focused={row.focused || undefined}
                className={cn(
                  className,
                  "cursor-pointer hover:bg-fill-hover aria-selected:bg-fill-selected aria-selected:font-medium",
                  "group-focus-visible/tree:data-focused:ring-2 group-focus-visible/tree:data-focused:ring-line-focus group-focus-visible/tree:data-focused:ring-inset",
                )}
                style={place}
                onClick={() => press(row)}
              >
                <Entry row={row} />
              </div>
            </FileRowMenu>
          );
        })}
      </div>
    </div>
  );
}

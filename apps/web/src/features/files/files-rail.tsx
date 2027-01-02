import { useFilesTreeState, useShallow } from "@sigo/files/headless";
import { useStore } from "@sigo/state/react";
import { Pin, Search, X } from "lucide-react";
import { useEffect, useRef } from "react";

import { Button, cn } from "../../ui/index.ts";
import { iconButtonClass } from "../shell/sidebar/sidebar-row.ts";
import { ChangesList } from "./changes-list.tsx";
import { filesRailTab } from "./files-rail-store.ts";
import { FilesTree } from "./files-tree.tsx";
import { useSpaceFiles } from "./space-files.ts";
import { useFileActions } from "./use-file-actions.ts";

const pressed = "aria-pressed:bg-fill-selected aria-pressed:text-fg!";

/** The files of the focused folder and what changed there, beside the panes (DeskFiles board). */
export function FilesRail({ onRetry }: { readonly onRetry: () => void }) {
  const { tree } = useSpaceFiles();
  const state = useFilesTreeState(
    tree,
    useShallow((current) => ({
      root: current.activeRoot,
      pinned: current.pinned,
      offline: current.offline,
      error: current.rootError,
      changes: current.changes,
      filterOpen: current.filterOpen,
      filterQuery: current.filterQuery,
      matches: current.filterMatchCount,
      searching: current.filterLoading,
    })),
  );
  const { root, filterOpen, filterQuery } = state;
  const tab = useStore(filesRailTab, (current) => current.tab);
  const actions = useFileActions(root);
  const field = useRef<HTMLInputElement>(null);
  const filterButton = useRef<HTMLButtonElement>(null);
  useEffect(() => {
    if (filterOpen) field.current?.focus();
  }, [filterOpen]);
  const closeFilter = () => {
    tree.closeFilter();
    filterButton.current?.focus();
  };
  const name = root?.name ?? "";
  const searched = tab === "files" && filterQuery.trim() !== "" && !state.searching;
  return (
    <aside
      aria-label="Files"
      data-slot="files-rail"
      className="flex h-full flex-col pr-(--card-gap) pb-(--card-gap) text-fg"
    >
      <div className="ring-hairline flex min-h-0 flex-1 flex-col overflow-hidden rounded-card bg-surface-card ring-line">
        <div
          role="region"
          aria-label={tab === "files" ? "Files" : "Changes"}
          className="flex min-h-0 flex-1 flex-col pt-1"
        >
          {root && (
            <div className="flex h-7 flex-none items-center gap-1.5 pr-2 pl-4 text-body">
              <span className="max-w-32 flex-none truncate font-semibold" title={root.rootPath}>
                {name}
              </span>
              <span className="min-w-0 flex-1 truncate text-label text-fg-subtle">
                {root.branch}
              </span>
              <button
                ref={filterButton}
                type="button"
                aria-label="Filter files"
                title="Filter files"
                aria-pressed={filterOpen}
                className={cn(iconButtonClass, pressed)}
                onClick={() => tree.toggleFilter()}
              >
                <Search aria-hidden="true" className="size-3.5" />
              </button>
              <button
                type="button"
                aria-label="Keep this folder"
                title="Keep this folder"
                aria-pressed={state.pinned}
                className={cn(iconButtonClass, pressed)}
                onClick={() => tree.togglePin()}
              >
                <Pin aria-hidden="true" className="size-3.5" />
              </button>
            </div>
          )}
          {root && filterOpen && (
            <div className="mx-2 my-1.5 flex h-7 flex-none items-center gap-2 rounded-capsule bg-fill-regular pr-1 pl-2.5 focus-within:ring-2 focus-within:ring-line-focus">
              <Search aria-hidden="true" className="size-3 flex-none text-fg-subtle" />
              <input
                ref={field}
                type="text"
                aria-label="Filter files"
                placeholder="File name or path"
                autoComplete="off"
                spellCheck={false}
                value={filterQuery}
                className="min-w-0 flex-1 border-0 bg-transparent p-0 text-body text-fg outline-none placeholder:text-fg-subtle"
                onChange={({ currentTarget }) => tree.setFilterQuery(currentTarget.value)}
                onKeyDown={(event) => {
                  if (event.key !== "Escape" || event.nativeEvent.isComposing) return;
                  event.preventDefault();
                  closeFilter();
                }}
              />
              {searched && (
                <span role="status" className="flex-none text-label text-fg-subtle tabular-nums">
                  {state.matches === 0 ? "No files" : state.matches.toLocaleString("en-US")}
                </span>
              )}
              <button
                type="button"
                aria-label="Close filter"
                title="Close filter"
                className="grid size-5 flex-none cursor-pointer place-items-center rounded-capsule border-0 bg-transparent text-fg-subtle outline-none hover:text-fg focus-visible:ring-2 focus-visible:ring-line-focus"
                onClick={closeFilter}
              >
                <X aria-hidden="true" className="size-3" />
              </button>
            </div>
          )}
          {root && state.offline && (
            <p role="status" className="m-0 flex-none px-4 py-1.5 text-label text-fg-muted">
              This computer is offline. This is what was read last.
            </p>
          )}
          {!root && state.error ? (
            <div role="alert" className="flex flex-col items-start gap-0.5 px-4 py-6 text-body">
              <span className="font-medium">Could not load files</span>
              <span className="mb-2 text-fg-muted">{state.error}</span>
              <Button type="button" variant="secondary" size="small" onClick={onRetry}>
                Try again
              </Button>
            </div>
          ) : !root ? (
            <p role="status" className="m-0 px-4 py-2 text-body text-fg-subtle">
              Opening the folder on the computer{"\u2026"}
            </p>
          ) : tab === "files" ? (
            <FilesTree tree={tree} label={`${name} files`} actions={actions} />
          ) : (
            <ChangesList
              changes={state.changes}
              folder={name}
              filter={filterOpen ? filterQuery : ""}
              actions={actions}
            />
          )}
        </div>
      </div>
    </aside>
  );
}

import type { FilesChangesSnapshot } from "@sigo/files/contract";
import { useVirtualizer } from "@tanstack/react-virtual";
import { useState, type KeyboardEvent } from "react";

import { ChangeCounts } from "../../ui/code/file-diff-view.tsx";
import { useRem, useRemeasureOnRem } from "../../ui/hooks/use-rem.ts";
import { canPinChange, ChangeEntryLabel } from "./change-entry.tsx";
import { FileRowMenu } from "./file-row-menu.tsx";
import type { FileActions } from "./use-file-actions.ts";

/** One row, `h-11`, in rem. */
const ROW_REM = 2.75;

function RailNote({ title, text }: { readonly title: string; readonly text: string }) {
  return (
    <div role="status" className="flex flex-col gap-0.5 px-4 py-6 text-body">
      <span className="font-medium text-fg">{title}</span>
      <span className="text-fg-muted">{text}</span>
    </div>
  );
}

/** Keeps the keyboard in the list: Up and Down go to the row before and after. */
function moveRow(event: KeyboardEvent<HTMLElement>, scrollTo: (index: number) => void) {
  const by = event.key === "ArrowDown" ? 1 : event.key === "ArrowUp" ? -1 : 0;
  const row = event.target instanceof Element && event.target.closest("[data-index]");
  if (!by || !row || !(row instanceof HTMLElement)) return;
  event.preventDefault();
  const next = Number(row.dataset.index) + by;
  const list = event.currentTarget;
  scrollTo(next);
  requestAnimationFrame(() =>
    list.querySelector<HTMLElement>(`[data-index="${next}"] button`)?.focus(),
  );
}

/** What changed in the folder since its last commit. A press opens the Changes sheet at that file. */
export function ChangesList({
  changes,
  folder,
  filter,
  actions,
}: {
  readonly changes: FilesChangesSnapshot | null;
  readonly folder: string;
  readonly filter: string;
  readonly actions: FileActions;
}) {
  const rem = useRem();
  const [scroller, setScroller] = useState<HTMLElement | null>(null);
  const wanted = filter.trim().toLowerCase();
  const entries = (changes?.entries ?? []).filter(({ path }) =>
    path.toLowerCase().includes(wanted),
  );
  // oxlint-disable-next-line react-hooks-js/incompatible-library, react/incompatible-library -- TanStack Virtual useVirtualizer returns non-memoizable helpers and is not passed to memoized children
  const virtualizer = useVirtualizer({
    count: entries.length,
    getScrollElement: () => scroller,
    estimateSize: () => ROW_REM * rem,
    getItemKey: (index) => entries[index]?.path ?? index,
    overscan: 8,
  });
  useRemeasureOnRem(virtualizer, rem);
  if (!changes)
    return (
      <p role="status" className="m-0 px-4 py-2 text-body text-fg-subtle">
        Reading the changes from the computer{"\u2026"}
      </p>
    );
  if (!changes.isGitRepo)
    return (
      <RailNote
        title="Not a Git repository"
        text="Changes are compared with the last commit, and this folder has none."
      />
    );
  if (changes.unavailable && changes.entries.length === 0)
    return (
      <RailNote
        title="Could not read the changes"
        text="Git did not answer. The list comes back with the next change in this folder."
      />
    );
  if (changes.entries.length === 0)
    return (
      <RailNote
        title="No working-tree changes"
        text={`What you or an agent changes in ${folder} is listed here until it is committed.`}
      />
    );
  const { fileCount, added, removed } = changes.summary;
  return (
    <>
      <div
        role="status"
        className="flex h-7 flex-none items-center gap-2 px-4 text-label text-fg-muted"
      >
        <span className="min-w-0 flex-1 truncate">
          {fileCount.toLocaleString("en-US")} {fileCount === 1 ? "file" : "files"} since the last
          commit
        </span>
        <ChangeCounts added={added} removed={removed} />
      </div>
      <div
        ref={setScroller}
        className="min-h-0 flex-1 overflow-x-hidden overflow-y-auto px-2 pb-2"
        onKeyDown={(event) => moveRow(event, (index) => virtualizer.scrollToIndex(index))}
      >
        <ul
          aria-label="Changed files"
          className="relative m-0 list-none p-0"
          style={{ height: virtualizer.getTotalSize() }}
        >
          {virtualizer.getVirtualItems().map(({ key, index, start }) => {
            const entry = entries[index];
            if (!entry) return null;
            const show = () => actions.showChange(entry.path);
            return (
              <li
                key={key}
                data-index={index}
                className="absolute inset-x-0 h-11"
                style={{ top: start }}
              >
                <FileRowMenu
                  path={entry.path}
                  actions={actions}
                  onPeek={show}
                  pinnable={canPinChange(entry)}
                >
                  <button
                    type="button"
                    title={entry.path}
                    className="flex h-full w-full cursor-pointer items-center gap-2 rounded-row border-0 bg-transparent px-2 text-fg outline-none hover:bg-fill-hover focus-visible:ring-2 focus-visible:ring-line-focus focus-visible:ring-inset"
                    onClick={show}
                    onKeyDown={(event) => {
                      if (event.key !== "Enter" || !canPinChange(entry)) return;
                      event.preventDefault();
                      actions.pin(entry.path);
                    }}
                  >
                    <ChangeEntryLabel entry={entry} colored />
                  </button>
                </FileRowMenu>
              </li>
            );
          })}
        </ul>
      </div>
    </>
  );
}

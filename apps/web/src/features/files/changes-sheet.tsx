import type { FilesChangeEntry } from "@sigo/files/contract";
import { useFilesTreeState, useShallow } from "@sigo/files/headless";
import { ChevronDown, ChevronUp, X } from "lucide-react";
import { useEffect, useRef, useState } from "react";

import { ChangeCounts } from "../../ui/code/file-diff-view.tsx";
import { Button, cn, Dialog, DialogContent, DialogTitle } from "../../ui/index.ts";
import { ViewSwitch } from "../../ui/view-switch.tsx";
import type { ChangesTarget } from "../peek/peek-slot.tsx";
import { ONE_PANE_BELOW_PX } from "../shell/shell-layout.ts";
import { iconButtonClass } from "../shell/sidebar/sidebar-row.ts";
import { useViewportWidth } from "../shell/viewport-width.ts";
import { canPinChange, ChangeEntryLabel, folderLabel } from "./change-entry.tsx";
import { ChangesStack } from "./changes-stack.tsx";
import { FileBody, FileNote } from "./file-body.tsx";
import { FileMenu } from "./file-menu.tsx";
import { joinPath, splitPath } from "./file-paths.ts";
import { FileStop } from "./file-stop.tsx";
import { useSpaceFiles } from "./space-files.ts";
import { useFileContent } from "./use-file.ts";
import { usePreviewKeys } from "./use-preview-keys.ts";

const VIEWS = [
  { value: "file", label: "File" },
  { value: "changes", label: "Changes" },
] as const;

type View = (typeof VIEWS)[number]["value"];

const NO_ENTRIES: readonly FilesChangeEntry[] = [];

const filesLabel = (count: number) =>
  `${count.toLocaleString("en-US")} ${count === 1 ? "file" : "files"}`;

/** The file that takes the place of one that was committed meanwhile. */
const stillThere = (entries: readonly FilesChangeEntry[], path: string | undefined) =>
  entries.find((entry) => entry.path === path) ??
  entries.find((entry) => path !== undefined && entry.path > path) ??
  entries.at(path === undefined ? 0 : -1);

function FileList({
  entries,
  current,
  onGo,
}: {
  readonly entries: readonly FilesChangeEntry[];
  readonly current: string;
  readonly onGo: (path: string) => void;
}) {
  const list = useRef<HTMLUListElement>(null);
  useEffect(() => {
    list.current?.querySelector('[aria-current="true"]')?.scrollIntoView({ block: "nearest" });
  }, [current]);
  const sum = (side: "added" | "removed") =>
    entries.reduce((total, entry) => total + (entry[side] ?? 0), 0);
  return (
    <nav
      aria-label="Changed files"
      className="flex w-68 flex-none flex-col border-e border-line-hair"
    >
      <div className="flex h-14 flex-none items-center gap-2 px-4.5 whitespace-nowrap">
        <h2 className="m-0 text-body-xl font-semibold">Changes</h2>
        <span className="flex-1 text-body text-fg-subtle">{filesLabel(entries.length)}</span>
        <ChangeCounts added={sum("added")} removed={sum("removed")} />
      </div>
      <ul ref={list} className="m-0 min-h-0 flex-1 list-none overflow-y-auto px-2.5 pb-2.5">
        {entries.map((entry) => {
          const on = entry.path === current;
          return (
            <li
              key={entry.path}
              className="[contain-intrinsic-height:--spacing(12)] [content-visibility:auto]"
            >
              <button
                type="button"
                title={entry.path}
                aria-current={on}
                className="flex h-12 w-full cursor-pointer items-center gap-2 rounded-row border-0 bg-transparent px-2 text-fg outline-none hover:bg-fill-hover focus-visible:ring-2 focus-visible:ring-line-focus focus-visible:ring-inset aria-[current=true]:bg-fill-selected"
                onClick={() => onGo(entry.path)}
              >
                <ChangeEntryLabel entry={entry} strong={on} />
              </button>
            </li>
          );
        })}
      </ul>
    </nav>
  );
}

function WholeFile({
  root,
  folder,
  entry,
}: {
  root: string;
  folder: string;
  entry: FilesChangeEntry;
}) {
  const { files } = useSpaceFiles();
  const place = { root, folder, path: entry.path };
  const state = useFileContent(files, place, false, "file");
  return (
    <>
      <FileNote note={state.note} />
      <FileBody
        state={state}
        place={place}
        path={joinPath(folder, entry.path)}
        // Only a Markdown preview has links, and this shows the source.
        onOpenFile={() => undefined}
      />
    </>
  );
}

/** Everything that differs from the last commit, to be read from the first file to the last (decision 0187). */
export function ChangesSheet({ target, close }: { target: ChangesTarget; close: () => void }) {
  const { files, tree, openAsPane } = useSpaceFiles();
  const { root, changes, offline } = useFilesTreeState(
    tree,
    useShallow(({ activeRoot, changes, offline }) => ({ root: activeRoot, changes, offline })),
  );
  const entries = changes?.entries ?? NO_ENTRIES;
  const [chosen, setChosen] = useState(target.path);
  const [goTo, setGoTo] = useState({ path: target.path ?? entries[0]?.path ?? "" });
  const [view, setView] = useState<View>("changes");
  const narrow = useViewportWidth() < ONE_PANE_BELOW_PX;
  const content = useRef<HTMLDivElement>(null);
  const current = stillThere(entries, chosen);
  const index = current ? entries.indexOf(current) : -1;
  const folder = root?.rootPath ?? "";
  const absolute = current ? joinPath(folder, current.path) : "";
  const pinnable = current !== undefined && canPinChange(current);
  const whole = view === "file" && pinnable;

  function go(path: string | undefined) {
    if (path === undefined) return;
    setChosen(path);
    setGoTo({ path });
  }
  const step = (by: 1 | -1) => go(entries[index + by]?.path);
  function pin() {
    close();
    openAsPane(absolute);
  }
  usePreviewKeys((key) => {
    if (key === "ArrowDown") step(1);
    else if (key === "ArrowUp") step(-1);
    else if (key === "Enter" && pinnable) pin();
    else if (key === " ") close();
    else return false;
    return true;
  });

  return (
    <Dialog open onOpenChange={(open) => !open && close()}>
      <DialogContent
        ref={content}
        data-slot="changes-sheet"
        close={false}
        aria-describedby={undefined}
        overlayClassName="bg-fill-scrim/40 backdrop-blur-sm [@media(prefers-reduced-transparency:reduce)]:backdrop-blur-none"
        className={cn(
          "top-14 bottom-11 mx-auto flex w-auto max-w-310 gap-0 overflow-hidden rounded-panel bg-surface-popover p-0",
          "max-sm:inset-x-4 max-sm:top-14 max-sm:bottom-11 max-sm:rounded-panel",
          "sm:top-14 sm:right-4 sm:bottom-11 sm:left-4 sm:w-auto sm:max-w-310 sm:translate-x-0 sm:translate-y-0",
          !narrow && "sm:right-25 sm:left-25",
        )}
        onOpenAutoFocus={(event) => {
          event.preventDefault();
          content.current?.focus({ preventScroll: true });
        }}
        // The peek slot gives the keyboard back.
        onCloseAutoFocus={(event) => event.preventDefault()}
      >
        <DialogTitle className="sr-only">Changes in {root?.name ?? "this folder"}</DialogTitle>
        {!narrow && current && <FileList entries={entries} current={current.path} onGo={go} />}
        <div className="flex min-w-0 flex-1 flex-col">
          <header
            data-slot="changes-header"
            className="flex h-14 flex-none items-center gap-3 pr-3 pl-5"
          >
            <div className="min-w-0 flex-1">
              {current && (
                <>
                  <div className="flex items-center gap-2.5">
                    <h2
                      data-slot="changes-current"
                      className={cn(
                        "m-0 min-w-0 truncate text-body-xl font-semibold",
                        current.status === "deleted" && "text-fg-muted line-through",
                      )}
                    >
                      {splitPath(current.path).name}
                    </h2>
                    <ChangeCounts added={current.added ?? 0} removed={current.removed ?? 0} />
                  </div>
                  <div className="truncate text-label text-fg-subtle">
                    {folderLabel(current.path)}
                  </div>
                </>
              )}
            </div>
            {narrow && current && (
              <div role="group" aria-label="Changed files" className="flex flex-none items-center">
                <button
                  type="button"
                  aria-label="Previous file"
                  title="Previous file"
                  disabled={index <= 0}
                  className={`${iconButtonClass} disabled:opacity-40`}
                  onClick={() => step(-1)}
                >
                  <ChevronUp aria-hidden="true" className="size-4" />
                </button>
                <span className="text-label text-fg-muted tabular-nums">
                  {index + 1} of {entries.length}
                </span>
                <button
                  type="button"
                  aria-label="Next file"
                  title="Next file"
                  disabled={index === entries.length - 1}
                  className={`${iconButtonClass} disabled:opacity-40`}
                  onClick={() => step(1)}
                >
                  <ChevronDown aria-hidden="true" className="size-4" />
                </button>
              </div>
            )}
            {pinnable && (
              <ViewSwitch
                views={VIEWS}
                view={view}
                onView={(next) => {
                  setView(next);
                  go(current?.path);
                }}
              />
            )}
            {pinnable && !narrow && (
              <Button type="button" variant="secondary" size="small" onClick={pin}>
                Open as pane
              </Button>
            )}
            <div className="flex flex-none">
              {current && (
                <FileMenu
                  path={absolute}
                  relative={current.path}
                  onOpenAsPane={narrow && pinnable ? pin : undefined}
                  onLeave={close}
                />
              )}
              <button
                type="button"
                aria-label="Close"
                title="Close"
                className={iconButtonClass}
                onClick={close}
              >
                <X aria-hidden="true" className="size-4" />
              </button>
            </div>
          </header>
          {offline && current && (
            <p role="status" className="m-0 flex-none px-5 pb-2.5 text-body text-fg-muted">
              This computer is offline. These are the last changes read.
            </p>
          )}
          {!root || !current ? (
            <FileStop
              title="Everything is committed"
              text={`What you or an agent changes in ${root?.name ?? "this folder"} next is shown here.`}
            />
          ) : whole ? (
            <WholeFile key={current.path} root={root.handle} folder={folder} entry={current} />
          ) : (
            <ChangesStack
              files={files}
              root={root.handle}
              entries={entries}
              goTo={goTo}
              onCurrent={setChosen}
            />
          )}
        </div>
      </DialogContent>
    </Dialog>
  );
}

import type { FilesChangeEntry } from "@sigo/files/contract";
import { useQuery } from "@tanstack/react-query";
import { useEffect, useLayoutEffect, useRef, useState, type ReactNode } from "react";

import { CODE_LINE_REM, CodeRows, codeRowsRem } from "../../ui/code/code-line-viewer.tsx";
import { ChangeCounts, diffNote, useDiffRows } from "../../ui/code/file-diff-view.tsx";
import { useRem } from "../../ui/hooks/use-rem.ts";
import { Button } from "../../ui/index.ts";
import { folderLabel } from "./change-entry.tsx";
import type { EnvironmentFiles } from "./environment-files.ts";
import { splitPath } from "./file-paths.ts";
import { fileDiffQuery } from "./file-queries.ts";

// Every changed file, one under the other, in one scroll container (decision 0187). A file is read
// when it comes near the view; before that its place has a height guessed from its counts.

/** Heights in rem: 64px and 40px. */
const HEAD_REM = 4;
const NOTE_REM = 2.5;
/** More changed lines than this wait behind `Show it`. */
const LARGE = 2_000;
/** Files this far outside the view are read ahead. */
const AHEAD = 800;

const NO_HUNKS: Parameters<typeof useDiffRows>[1] = [];

const changedLines = ({ added, removed }: FilesChangeEntry) => (added ?? 0) + (removed ?? 0);

const guessedRem = (entry: FilesChangeEntry) =>
  entry.binary || changedLines(entry) > LARGE
    ? NOTE_REM
    : (changedLines(entry) + 6) * CODE_LINE_REM;

export interface ChangeSection {
  readonly entry: FilesChangeEntry;
  readonly top: number;
  readonly head: number;
  readonly height: number;
}

/**
 * Where each file starts in pixels, one under the other. The first one has no head: the sheet's header names it.
 * `heights` are the known heights in rem.
 */
export function stackSections(
  entries: readonly FilesChangeEntry[],
  heights: Readonly<Record<string, number>>,
  rem: number,
): readonly ChangeSection[] {
  let top = 0;
  return entries.map((entry, index) => {
    const head = index === 0 ? 0 : HEAD_REM * rem;
    const height = head + (heights[entry.path] ?? guessedRem(entry)) * rem;
    const section = { entry, top, head, height };
    top += height;
    return section;
  });
}

function Note({ children }: { readonly children: ReactNode }) {
  return (
    <div className="sticky left-0 flex h-10 w-fit items-center gap-3 px-5 text-body text-fg-muted">
      {children}
    </div>
  );
}

function SectionBody({
  files,
  root,
  entry,
  top,
  scroller,
  onHeight,
}: {
  readonly files: EnvironmentFiles;
  readonly root: string;
  readonly entry: FilesChangeEntry;
  readonly top: number;
  readonly scroller: HTMLElement | null;
  readonly onHeight: (path: string, height: number) => void;
}) {
  const { path } = entry;
  const diff = useQuery({ ...fileDiffQuery(files, root, path), enabled: !entry.binary });
  const rows = useDiffRows(path, diff.data?.hunks ?? NO_HUNKS, diff.data?.meta.sensitive ?? true);
  const note = entry.binary
    ? "This file has no preview. It is not text or an image."
    : diff.data && diffNote(diff.data);
  const height = note || (diff.error && !diff.data) ? NOTE_REM : codeRowsRem(rows);
  const known = Boolean(note ?? diff.data ?? diff.error);
  useLayoutEffect(() => {
    if (known) onHeight(path, height);
  }, [known, path, height, onHeight]);
  if (note) return <Note>{note}</Note>;
  if (diff.data) return <CodeRows rows={rows} scroller={scroller} top={top} />;
  if (diff.error)
    return (
      <Note>
        This change could not be read.
        <Button type="button" variant="secondary" size="small" onClick={() => void diff.refetch()}>
          Try again
        </Button>
      </Note>
    );
  return (
    <Note>
      <span role="status">Reading the change from the computer{"\u2026"}</span>
    </Note>
  );
}

/** The file at the top of the view, and how far into it the view is. */
interface Anchor {
  readonly path: string;
  readonly offset: number;
}

/** The nearest place that the content can scroll to. */
const reachable = ({ scrollHeight, clientHeight }: HTMLElement, top: number) =>
  Math.max(0, Math.min(top, scrollHeight - clientHeight));

export function ChangesStack({
  files,
  root,
  entries,
  goTo,
  onCurrent,
}: {
  readonly files: EnvironmentFiles;
  readonly root: string;
  readonly entries: readonly FilesChangeEntry[];
  /** A file that the person chose. A new object goes there again. */
  readonly goTo: { readonly path: string };
  /** The view reached another file by scrolling. */
  readonly onCurrent: (path: string) => void;
}) {
  const rem = useRem();
  const [scroller, setScroller] = useState<HTMLElement | null>(null);
  const [view, setView] = useState({ top: 0, height: 0 });
  const [heights, setHeights] = useState<Readonly<Record<string, number>>>({});
  const [shown, setShown] = useState<ReadonlySet<string>>(new Set());
  const anchor = useRef<Anchor>({ ...goTo, offset: 0 });
  const sections = stackSections(entries, heights, rem);
  const last = sections.at(-1);

  useEffect(() => {
    if (!scroller) return;
    const measure = () => setView((current) => ({ ...current, height: scroller.clientHeight }));
    const observer = new ResizeObserver(measure);
    observer.observe(scroller);
    return () => observer.disconnect();
  }, [scroller]);

  // What arrives above the reader must not move what they read.
  useLayoutEffect(() => {
    if (!scroller) return;
    const section = sections.find(({ entry }) => entry.path === anchor.current.path);
    if (!section) return;
    scroller.scrollTo({ top: reachable(scroller, section.top + anchor.current.offset) });
  }, [scroller, sections]);

  useLayoutEffect(() => {
    if (!scroller) return;
    anchor.current = { path: goTo.path, offset: 0 };
    const section = stackSections(entries, heights, rem).find(
      ({ entry }) => entry.path === goTo.path,
    );
    if (section) scroller.scrollTo({ top: reachable(scroller, section.top) });
    // oxlint-disable-next-line react-hooks/exhaustive-deps, react-hooks-js/exhaustive-deps -- Only a new choice goes there; the effect above follows the heights.
  }, [scroller, goTo]);

  function onScroll(element: HTMLElement) {
    const { scrollTop } = element;
    setView((current) => ({ ...current, top: scrollTop }));
    // It is where the file belongs, so nobody read on: this component scrolled there, or the browser
    // did when the content became shorter.
    const kept = sections.find(({ entry }) => entry.path === anchor.current.path);
    if (kept && Math.abs(scrollTop - reachable(element, kept.top + anchor.current.offset)) < 2)
      return;
    const section = sections.findLast(({ top }) => top <= scrollTop + 1) ?? sections[0];
    if (!section) return;
    anchor.current = { path: section.entry.path, offset: scrollTop - section.top };
    onCurrent(section.entry.path);
  }

  const near = sections.filter(
    ({ top, height }) => top < view.top + view.height + AHEAD && top + height > view.top - AHEAD,
  );
  return (
    <div
      ref={setScroller}
      role="region"
      aria-label="What changed"
      // A focusable region scrolls with the keyboard.
      tabIndex={0}
      data-slot="changes-stack"
      className="relative min-h-0 flex-1 overflow-auto outline-none [overflow-anchor:none] focus-visible:ring-2 focus-visible:ring-line-focus focus-visible:ring-inset"
      onScroll={({ currentTarget }) => onScroll(currentTarget)}
    >
      <div className="relative min-w-full" style={{ height: last ? last.top + last.height : 0 }}>
        {near.map(({ entry, top, head }) => {
          const { path } = entry;
          const waits = !entry.binary && changedLines(entry) > LARGE && !shown.has(path);
          return (
            <section
              key={path}
              aria-label={path}
              data-change={path}
              className="absolute left-0 min-w-full"
              style={{ top }}
            >
              {head > 0 && (
                <div className="pt-3">
                  <div className="h-13 border-t border-line-hair">
                    <div className="sticky left-0 flex h-full w-fit items-center gap-2.5 px-5">
                      <h3
                        className={`m-0 text-body-lg font-semibold ${entry.status === "deleted" ? "text-fg-muted line-through" : ""}`}
                      >
                        {splitPath(path).name}
                      </h3>
                      <ChangeCounts added={entry.added ?? 0} removed={entry.removed ?? 0} />
                      <span className="text-label text-fg-subtle">{folderLabel(path)}</span>
                    </div>
                  </div>
                </div>
              )}
              {waits ? (
                <Note>
                  A large change.
                  <Button
                    type="button"
                    variant="secondary"
                    size="small"
                    onClick={() => setShown(new Set([...shown, path]))}
                  >
                    Show it
                  </Button>
                </Note>
              ) : (
                <SectionBody
                  files={files}
                  root={root}
                  entry={entry}
                  top={top + head}
                  scroller={scroller}
                  onHeight={(name, height) =>
                    setHeights((current) =>
                      current[name] === height ? current : { ...current, [name]: height },
                    )
                  }
                />
              )}
            </section>
          );
        })}
      </div>
    </div>
  );
}

import {
  cutLinesText,
  DIFF_ABOUT,
  fileCountLabel,
  fileName,
  folderName,
  noLinesText,
  type ReviewDiffView,
  type ReviewFileView,
} from "@sigo/bots/contract";
import { buildDiffLineRows } from "@sigo/code-view";
import { useState, type ReactNode } from "react";

import { CodeRows, codeRowsRem } from "./code/code-line-viewer.tsx";
import { ChangeCounts, useDiffRows } from "./code/file-diff-view.tsx";
import { CardBones } from "./decision-card-marks.tsx";
import {
  CardClose,
  CardMissing,
  CardProblem,
  CardSmallButton,
  DecisionCardSurface,
} from "./decision-card-parts.tsx";
import { useRem } from "./hooks/use-rem.ts";
import { thinScrollPointer } from "./lib/thin-scroll.ts";

// Heights in rem, because the place of the lines under them is computed: 64px, 40px and 34px.
const HEAD_REM = 4;
const NOTE_REM = 2.5;
const CUT_REM = 2.125;

type WaitingFile = Extract<ReviewFileView, { readonly reading: boolean }>;

function canShow(file: ReviewFileView): file is WaitingFile {
  return "reading" in file;
}

/** Where each file starts in the list, in rem; its lines are drawn only near the view, so it must be known before. */
function fileTops(files: readonly ReviewFileView[]) {
  let top = 0;
  return files.map((file) => {
    const start = top;
    top +=
      HEAD_REM +
      (file.kind === "lines"
        ? codeRowsRem(buildDiffLineRows({ hunks: file.hunks })) + (file.cutLines > 0 ? CUT_REM : 0)
        : NOTE_REM);
    return { file, top: start };
  });
}

/** Everything that a revision changed, as one diff that Sigo took itself. The host puts it over the page. */
export function ReviewChanges({
  diff,
  onClose,
  onShowFile,
}: {
  readonly diff: ReviewDiffView;
  readonly onClose: () => void;
  /** Shows the lines of a file that waits for it, or the rest of them. */
  readonly onShowFile: (path: string) => void;
}) {
  const rem = useRem();
  const [scroller, setScroller] = useState<HTMLElement | null>(null);
  return (
    <DecisionCardSurface
      aria-label="Changes"
      data-slot="review-changes"
      tabIndex={-1}
      className="max-h-full min-h-0"
    >
      <header
        data-slot="review-changes-header"
        className="flex flex-none items-center gap-3 text-body-lg leading-5.25"
      >
        <h3 className="m-0 text-title leading-6.5 font-semibold">Changes</h3>
        {diff.state === "ready" && (
          <span className="tabular-nums">
            {fileCountLabel(diff.fileCount)}{" "}
            <span className="text-fg-diff-added">+{diff.added}</span>{" "}
            <span className="text-fg-diff-removed">
              {"\u2212"}
              {diff.removed}
            </span>
          </span>
        )}
        <span className="flex-1" />
        <CardClose onClose={onClose} />
      </header>
      <p className="m-0 mt-1 mb-0.5 flex-none text-fg-muted">{DIFF_ABOUT}</p>
      {diff.state === "ready" && diff.missing && <CardMissing lines={diff.missing} />}
      {diff.state === "loading" && (
        <div className="pt-1.5 pb-1">
          <CardBones
            label="Loading the changes"
            bones={[
              "mt-2.5 h-3.5 w-[34%]",
              "mt-2.5 h-3 w-[72%]",
              "mt-2.5 h-3 w-[58%]",
              "mt-2.5 h-3 w-[64%]",
              "mt-6.5 h-3.5 w-[30%]",
              "mt-2.5 h-3 w-[80%]",
              "mt-2.5 h-3 w-[46%]",
            ]}
          />
        </div>
      )}
      {diff.state === "failed" && (
        <>
          <CardProblem>The changes could not be read. {diff.reason}</CardProblem>
          <CardSmallButton className="mt-3" onClick={onClose}>
            Close
          </CardSmallButton>
        </>
      )}
      {diff.state === "ready" && (
        <div
          ref={setScroller}
          role="region"
          aria-label="What changed"
          // A focusable region scrolls with the keyboard.
          tabIndex={0}
          {...thinScrollPointer}
          className="thin-scroll -mx-5.5 min-h-0 flex-1 overflow-auto outline-none focus-visible:ring-2 focus-visible:ring-line-focus focus-visible:ring-inset"
        >
          {fileTops(diff.files).map(({ file, top }) => (
            <section key={file.path} aria-label={file.path} className="w-max min-w-full">
              <FileHead file={file} />
              {file.kind === "lines" ? (
                <FileLines
                  file={file}
                  top={(top + HEAD_REM) * rem}
                  scroller={scroller}
                  onShowRest={() => onShowFile(file.path)}
                />
              ) : (
                <FileNote>
                  {noLinesText(file)}
                  {canShow(file) && (
                    <CardSmallButton disabled={file.reading} onClick={() => onShowFile(file.path)}>
                      {file.reading
                        ? "Reading\u2026"
                        : file.kind === "failed"
                          ? "Try again"
                          : "Show it"}
                    </CardSmallButton>
                  )}
                </FileNote>
              )}
            </section>
          ))}
        </div>
      )}
    </DecisionCardSurface>
  );
}

function FileHead({ file }: { readonly file: ReviewFileView }) {
  const counted = file.kind === "lines" || canShow(file);
  return (
    <div className="pt-3">
      <div className="h-13 border-t border-line-hair">
        <div className="sticky left-0 flex h-full w-fit items-center gap-2.5 px-5">
          <h4 className="m-0 text-body-lg font-semibold">{fileName(file.path)}</h4>
          {counted && <ChangeCounts added={file.added} removed={file.removed} />}
          {file.fact && <span className="text-body whitespace-nowrap">{file.fact}</span>}
          <span className="text-label text-fg-subtle">{folderName(file.path)}</span>
        </div>
      </div>
    </div>
  );
}

function FileNote({ children }: { readonly children: ReactNode }) {
  return (
    <div className="sticky left-0 flex h-10 w-fit items-start gap-3 px-5 leading-7 text-fg-muted">
      {children}
    </div>
  );
}

function FileLines({
  file,
  top,
  scroller,
  onShowRest,
}: {
  readonly file: Extract<ReviewFileView, { kind: "lines" }>;
  readonly top: number;
  readonly scroller: HTMLElement | null;
  readonly onShowRest: () => void;
}) {
  // A revision may hold secrets, so its text is not kept in the cache of the highlighter.
  const rows = useDiffRows(file.path, file.hunks, true);
  return (
    <>
      <CodeRows rows={rows} scroller={scroller} top={top} />
      {file.cutLines > 0 && (
        <div className="sticky left-0 flex h-8.5 w-fit items-center gap-3 pl-17.5 text-label text-fg-subtle">
          {cutLinesText(file.cutLines)}
          <CardSmallButton className="self-center" onClick={onShowRest}>
            Show it
          </CardSmallButton>
        </div>
      )}
    </>
  );
}

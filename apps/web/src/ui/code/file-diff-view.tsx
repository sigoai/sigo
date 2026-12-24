import {
  buildDiffLineRows,
  extractDiffTokenizationInputs,
  formatDiffCounts,
  mapTokensToLineNumbers,
  type CodeLineRow,
  type DiffHunk,
} from "@sigo/code-view";
import type { FilesFileDiffReply } from "@sigo/files/client";

import { CodeLineViewer } from "./code-line-viewer.tsx";
import { useSyntaxHighlight } from "./syntax-highlight-client.ts";

/** The lines of a diff in the colors of their code. */
export function useDiffRows(
  path: string,
  hunks: readonly DiffHunk[],
  sensitive: boolean,
): readonly CodeLineRow[] {
  const code = extractDiffTokenizationInputs(hunks);
  const after = useSyntaxHighlight({ code: code.newCode, pathOrLang: path, sensitive });
  const before = useSyntaxHighlight({ code: code.oldCode, pathOrLang: path, sensitive });
  return buildDiffLineRows({
    hunks,
    newTokensByLineNumber: mapTokensToLineNumbers(code.newLineNumbers, after.tokens),
    oldTokensByLineNumber: mapTokensToLineNumbers(code.oldLineNumbers, before.tokens),
  });
}

/** Why a change has no lines to show; undefined when it has some. */
export function diffNote({ meta, hunks }: FilesFileDiffReply): string | undefined {
  if (meta.binary) return "This file has no preview. It is not text or an image.";
  if (meta.oversized) return "This file is too large to show its changes.";
  return hunks.length === 0 ? "This change has no lines to show." : undefined;
}

/** What changed in one file, in its own scroll container. */
export function FileDiffView({
  path,
  diff,
  ariaLabel,
}: {
  readonly path: string;
  readonly diff: FilesFileDiffReply;
  readonly ariaLabel?: string | undefined;
}) {
  const rows = useDiffRows(path, diff.hunks, diff.meta.sensitive);
  const note = diffNote(diff);
  if (note) return <p className="m-0 px-5 py-2 text-body text-fg-muted">{note}</p>;
  return <CodeLineViewer path={path} rows={rows} ariaLabel={ariaLabel} />;
}

/** How many lines were added and removed; a side without lines is left out. */
export function ChangeCounts({
  added,
  removed,
}: {
  readonly added: number;
  readonly removed: number;
}) {
  const counts = formatDiffCounts(added, removed);
  return (
    <span className="flex flex-none gap-1.5 text-caption tabular-nums">
      <span className="sr-only">{counts.ariaLabel}</span>
      {added > 0 && (
        <span aria-hidden="true" className="text-fg-diff-added">
          {counts.added}
        </span>
      )}
      {removed > 0 && (
        <span aria-hidden="true" className="text-fg-diff-removed">
          {counts.removed}
        </span>
      )}
    </span>
  );
}

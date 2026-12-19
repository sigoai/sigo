import {
  buildDiffLineRows,
  extractDiffTokenizationInputs,
  formatDiffCounts,
  mapFileTokensByLineNumber,
  mapTokensToLineNumbers,
  type LineRange,
} from "@sigo/code-view";
import type { FilesFileDiffReply } from "@sigo/files/client";

import { CodeLineViewer } from "./code-line-viewer.tsx";
import {
  useSyntaxHighlight,
  type SyntaxHighlightClient,
  type SyntaxHighlightState,
} from "./syntax-highlight-client.ts";

export type FileDiffViewState =
  | {
      readonly status: "idle";
      readonly diff: undefined;
      readonly error: undefined;
    }
  | {
      readonly status: "loading";
      readonly diff: undefined;
      readonly error: undefined;
    }
  | {
      readonly status: "ready";
      readonly diff: FilesFileDiffReply;
      readonly error: undefined;
    }
  | {
      readonly status: "error";
      readonly diff: undefined;
      readonly error: { readonly code: string; readonly message: string };
    };

// Shared read-only unified diff viewer and `+N −M` header counters (ADR-0038, ADR-0039, Decision 0038 & 0081, SIGO-428).
// Consumed identically by FilePeek, FilePane (SIGO-432), and the future Changes view.

const DIFF_SKELETON_BARS: readonly { readonly id: string; readonly width: number }[] = [
  { id: "d0", width: 180 },
  { id: "d1", width: 300 },
  { id: "d2", width: 260 },
  { id: "d3", width: 0 },
  { id: "d4", width: 340 },
  { id: "d5", width: 220 },
  { id: "d6", width: 280 },
  { id: "d7", width: 160 },
];

export interface FileDiffCountsProps {
  readonly added: number;
  readonly removed: number;
  readonly className?: string | undefined;
}

/** Compact monospace `+N −M` diff counter matching FilePeek header / pane chrome. */
export function FileDiffCounts({ added, removed, className }: FileDiffCountsProps) {
  const formatted = formatDiffCounts(added, removed);
  return (
    <span
      aria-label={formatted.ariaLabel}
      className={className ? `file-peek-diff-counts ${className}` : "file-peek-diff-counts"}
      data-slot="file-peek-diff-counts"
    >
      <span className="file-peek-diff-added">{formatted.added}</span>
      <span className="file-peek-diff-removed">{formatted.removed}</span>
    </span>
  );
}

export interface FileDiffViewProps {
  readonly path: string;
  readonly diffState: FileDiffViewState;
  /** Optional full current file text when already loaded (provides full-file syntax state for context & added lines). */
  readonly fileText?: string | null | undefined;
  readonly sensitive?: boolean | undefined;
  readonly selectedRange?: LineRange | null | undefined;
  readonly justWrittenRanges?: readonly LineRange[] | undefined;
  readonly targetLine?: number | null | undefined;
  readonly highlightClient?: SyntaxHighlightClient | undefined;
  readonly onLinePointerDown?: ((lineNumber: number, shiftKey: boolean) => void) | undefined;
  readonly onLinePointerEnter?: ((lineNumber: number) => void) | undefined;
  readonly ariaLabel?: string | undefined;
}

function combineHighlightStates(
  hasNewCode: boolean,
  newState: SyntaxHighlightState,
  hasOldCode: boolean,
  oldState: SyntaxHighlightState,
): SyntaxHighlightState {
  if (!hasNewCode && !hasOldCode) return "plain";
  const states: SyntaxHighlightState[] = [];
  if (hasNewCode) states.push(newState);
  if (hasOldCode) states.push(oldState);
  if (states.includes("ready")) return "ready";
  if (states.includes("plain")) return "plain";
  return "degraded";
}

export function FileDiffView({
  path,
  diffState,
  fileText,
  sensitive = false,
  selectedRange,
  justWrittenRanges,
  targetLine,
  highlightClient,
  onLinePointerDown,
  onLinePointerEnter,
  ariaLabel = "File content",
}: FileDiffViewProps) {
  const readyHunks = diffState.status === "ready" ? diffState.diff.hunks : [];
  const canHighlight =
    diffState.status === "ready" &&
    !diffState.diff.meta.binary &&
    !diffState.diff.meta.oversized &&
    readyHunks.length > 0;
  const effectiveSensitive =
    sensitive || (diffState.status === "ready" && diffState.diff.meta.sensitive);

  const tokenInputs = extractDiffTokenizationInputs(readyHunks);
  const useFullNewFile = typeof fileText === "string" && fileText.length > 0;
  const newCodeToHighlight = useFullNewFile ? fileText : tokenInputs.newCode;

  const newHighlight = useSyntaxHighlight({
    code: newCodeToHighlight,
    pathOrLang: path,
    enabled: canHighlight && newCodeToHighlight.length > 0,
    sensitive: effectiveSensitive,
    client: highlightClient,
  });

  const oldHighlight = useSyntaxHighlight({
    code: tokenInputs.oldCode,
    pathOrLang: path,
    enabled: canHighlight && tokenInputs.oldCode.length > 0,
    sensitive: effectiveSensitive,
    client: highlightClient,
  });

  if (diffState.status === "idle" || diffState.status === "loading") {
    return (
      <div
        role="status"
        aria-label="Reading diff from the computer"
        className="file-peek-loading"
        data-slot="file-diff-loading"
      >
        {DIFF_SKELETON_BARS.map((bar) => (
          <span
            key={bar.id}
            aria-hidden="true"
            className="file-peek-skeleton-bar"
            data-bar-w={bar.width}
          />
        ))}
      </div>
    );
  }

  if (diffState.status === "error") {
    return (
      <div role="status" className="file-peek-binary" data-slot="file-diff-error">
        <span className="file-peek-binary-title">{diffState.error.message}</span>
        <span className="file-peek-binary-meta">{path}</span>
      </div>
    );
  }

  const { meta, hunks } = diffState.diff;

  if (meta.oversized) {
    return (
      <div role="status" className="file-peek-binary" data-slot="file-diff-oversized">
        <span className="file-peek-binary-title">Diff unavailable for large files</span>
        <span className="file-peek-binary-meta">Files over 512 KB do not provide a diff.</span>
      </div>
    );
  }

  if (meta.binary) {
    return (
      <div role="status" className="file-peek-binary" data-slot="file-diff-binary">
        <span className="file-peek-binary-title">Binary file, no diff</span>
        <span className="file-peek-binary-meta">{path}</span>
      </div>
    );
  }

  if (hunks.length === 0) {
    return (
      <div role="status" className="file-peek-binary" data-slot="file-diff-empty">
        <span className="file-peek-binary-title">No changes relative to HEAD</span>
        <span className="file-peek-binary-meta">{path}</span>
      </div>
    );
  }

  const newTokensByLineNumber = useFullNewFile
    ? mapFileTokensByLineNumber(newHighlight.tokens)
    : mapTokensToLineNumbers(tokenInputs.newLineNumbers, newHighlight.tokens);
  const oldTokensByLineNumber = mapTokensToLineNumbers(
    tokenInputs.oldLineNumbers,
    oldHighlight.tokens,
  );

  const rows = buildDiffLineRows({
    hunks,
    newTokensByLineNumber,
    oldTokensByLineNumber,
    selectedRange,
    justWrittenRanges,
    targetLine,
  });

  const combinedHighlightState = combineHighlightStates(
    newCodeToHighlight.length > 0,
    newHighlight.state,
    tokenInputs.oldCode.length > 0,
    oldHighlight.state,
  );

  return (
    <CodeLineViewer
      path={path}
      text=""
      lines={[]}
      rows={rows}
      sensitive={effectiveSensitive}
      selectedRange={selectedRange}
      justWrittenRanges={justWrittenRanges}
      targetLine={targetLine}
      highlightClient={highlightClient}
      highlightStateOverride={combinedHighlightState}
      onLinePointerDown={onLinePointerDown}
      onLinePointerEnter={onLinePointerEnter}
      ariaLabel={ariaLabel}
    />
  );
}

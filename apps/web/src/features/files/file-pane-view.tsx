import { isMarkdownPath, type LineRange } from "@sigo/code-view";
import type { FilesChangeEntry } from "@sigo/files/contract";
import { useState } from "react";

import {
  ContextMenu,
  ContextMenuContent,
  ContextMenuTrigger,
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuTrigger,
} from "../../ui/index.ts";
import { CodeLineViewer } from "./code-line-viewer.tsx";
import {
  CONTEXT_PARTS,
  DROPDOWN_PARTS,
  FilePaneHeaderIcon,
  FilePaneMenuItems,
  PaneActionsDotsIcon,
  diffStatsAriaLabel,
  isPaneMenuTrigger,
  keepFocusElsewhere,
  type FilePaneMenuProps,
} from "./file-pane-menu.tsx";
import { filePathBasename, type FilePaneDiffRenderer } from "./file-pane-requests.ts";
import { formatFileSize, type FileReadViewState } from "./file-read-query.ts";
import {
  computeFileStatusStrip,
  FileBlobImageViewer,
  FileLoadingSkeleton,
  FileViewModeTabs,
  type FileStatusStrip,
} from "./file-view-shared.tsx";
import { MarkdownPreview } from "./markdown-preview.tsx";
import type { SyntaxHighlightClient } from "./syntax-highlight-client.ts";

export type FilePaneMode = "file" | "diff";
export type FilePaneMarkdownMode = "preview" | "source";

export interface FilePaneViewProps {
  readonly absolutePath: string;
  readonly path: string;
  readonly rootName: string;
  readonly branch?: string | null | undefined;
  readonly readState: FileReadViewState;
  readonly change?: FilesChangeEntry | undefined;
  readonly focused: boolean;
  readonly expanded: boolean;
  readonly zoomDisabled: boolean;
  readonly closeDisabled: boolean;
  readonly resize?: { readonly disabled: boolean; readonly onStart: () => void } | undefined;
  readonly onFocus: () => void;
  readonly onToggleExpand: () => void;
  readonly onSplit?: ((direction: "right" | "down") => void) | undefined;
  readonly onClose: () => void;
  readonly onOpenFileLink?: ((targetPath: string) => void) | undefined;
  readonly onCopyPath?: (() => void) | undefined;
  readonly onCopyRelativePath?: (() => void) | undefined;
  /** Optional Diff view slot (SIGO-428 `FileDiffView` integration point). */
  readonly renderDiffContent?: FilePaneDiffRenderer | undefined;
  readonly diffContext?:
    | {
        readonly environmentId: string;
        readonly rootHandle: string;
        readonly revision: number;
      }
    | undefined;
  readonly highlightClient?: SyntaxHighlightClient | undefined;
  /** Optional live agent-write status strip override (SIGO-430). */
  readonly statusStrip?: FileStatusStrip | undefined;
  /** Optional live agent just-written line ranges (SIGO-430). */
  readonly justWrittenRanges?: readonly LineRange[] | undefined;
  readonly defaultMode?: FilePaneMode | undefined;
  readonly nowMs?: number | undefined;
}

/** Pure presentational File pane card (FilePeek `pane` board, Decisions 0021, 0025, 0081). */
export function FilePaneView({
  absolutePath,
  path,
  rootName,
  branch,
  readState,
  change,
  focused,
  expanded,
  zoomDisabled,
  closeDisabled,
  resize,
  onFocus,
  onToggleExpand,
  onSplit,
  onClose,
  onOpenFileLink,
  onCopyPath,
  onCopyRelativePath,
  renderDiffContent,
  diffContext,
  highlightClient,
  statusStrip: statusStripOverride,
  justWrittenRanges,
  defaultMode = "file",
  nowMs,
}: FilePaneViewProps) {
  const [viewModeState, setViewModeState] = useState<{
    readonly key: string;
    readonly mode: FilePaneMode;
  } | null>(null);
  const [markdownModeState, setMarkdownModeState] = useState<{
    readonly key: string;
    readonly mode: FilePaneMarkdownMode;
  } | null>(null);

  const name = filePathBasename(path || absolutePath);
  const metaParts = [rootName, branch].filter((part): part is string => Boolean(part));
  const metaText = metaParts.join(" · ");

  const isGone = readState.status === "gone";
  const isTextReady =
    (readState.status === "ready" || readState.status === "gone") &&
    readState.document.meta.kind === "text";
  const isTruncated = Boolean(readState.meta?.truncated);
  const isMarkdownReady =
    readState.status === "ready" &&
    readState.document.meta.kind === "text" &&
    !isTruncated &&
    isMarkdownPath(path);

  const addedCount = change?.added ?? 0;
  const removedCount = change?.removed ?? 0;
  const hasDiffStats = addedCount > 0 || removedCount > 0;
  const canShowDiffToggle =
    isTextReady &&
    !isTruncated &&
    !isGone &&
    (change !== undefined || readState.meta?.gitState !== null);

  const mode: FilePaneMode =
    canShowDiffToggle && viewModeState?.key === absolutePath ? viewModeState.mode : defaultMode;
  const markdownMode: FilePaneMarkdownMode =
    markdownModeState?.key === absolutePath ? markdownModeState.mode : "preview";

  const statusStrip = computeFileStatusStrip(readState, statusStripOverride, nowMs);

  const menuProps: FilePaneMenuProps = {
    expanded,
    zoomDisabled,
    closeDisabled,
    resize,
    onToggleExpand,
    onSplit,
    onCopyPath,
    onCopyRelativePath,
    onClose,
  };

  return (
    <ContextMenu>
      <ContextMenuTrigger asChild>
        <section
          aria-label={`${name} file pane`}
          data-slot="file-pane-card"
          data-focused={focused}
          data-file-path={absolutePath}
          className="layout-pane file-pane-card"
          onFocusCapture={(event) => {
            if (!isPaneMenuTrigger(event.target)) onFocus();
          }}
          onPointerDownCapture={onFocus}
        >
          <header data-slot="file-pane-head" className="file-pane-head">
            <FilePaneHeaderIcon />
            <h2 className="file-pane-name" data-gone={isGone || undefined} title={absolutePath}>
              {name}
            </h2>
            <span className="file-pane-meta" title={metaText || undefined}>
              {metaText}
            </span>
            {hasDiffStats && (
              <span
                aria-label={diffStatsAriaLabel(addedCount, removedCount)}
                className="file-pane-diff-stats"
                data-slot="file-pane-diff-stats"
              >
                <span className="file-pane-diff-added">+{addedCount}</span>
                <span className="file-pane-diff-removed">{"\u2212" + String(removedCount)}</span>
              </span>
            )}
            <FileViewModeTabs
              dataSlot="file-pane-view-tabs"
              isMarkdownReady={isMarkdownReady}
              canShowDiff={canShowDiffToggle}
              isDiffActive={mode === "diff" && canShowDiffToggle}
              markdownMode={markdownMode}
              onSelectFile={() => setViewModeState({ key: absolutePath, mode: "file" })}
              onSelectDiff={() => setViewModeState({ key: absolutePath, mode: "diff" })}
              onSelectMarkdownMode={(next) =>
                setMarkdownModeState({ key: absolutePath, mode: next })
              }
            />
            <DropdownMenu>
              <DropdownMenuTrigger asChild>
                <button
                  type="button"
                  aria-label="Pane actions"
                  data-pane-menu=""
                  className="file-pane-actions-btn"
                >
                  <PaneActionsDotsIcon />
                </button>
              </DropdownMenuTrigger>
              <DropdownMenuContent align="end" onCloseAutoFocus={keepFocusElsewhere}>
                <FilePaneMenuItems parts={DROPDOWN_PARTS} {...menuProps} />
              </DropdownMenuContent>
            </DropdownMenu>
          </header>

          {statusStrip && (
            <p role="status" className="file-peek-strip" data-slot="file-pane-strip">
              {statusStrip.live && <span aria-hidden="true" className="file-peek-strip-live-dot" />}
              <span className="file-peek-strip-text">{statusStrip.text}</span>
              {statusStrip.right && (
                <span className="file-peek-strip-right">{statusStrip.right}</span>
              )}
            </p>
          )}

          <div className="file-pane-body">
            {readState.status === "loading" && (
              <FileLoadingSkeleton dataSlot="file-pane-loading" barCount={10} />
            )}

            {readState.status === "error" && (
              <div role="status" className="file-pane-placeholder" data-slot="file-pane-error">
                <span className="file-pane-placeholder-title">{readState.error.message}</span>
                <span className="file-pane-placeholder-detail">{absolutePath}</span>
              </div>
            )}

            {(readState.status === "ready" || readState.status === "gone") &&
              readState.document.meta.kind === "binary" && (
                <div role="status" className="file-pane-placeholder" data-slot="file-pane-binary">
                  <span className="file-pane-placeholder-title">Binary file, no preview</span>
                  <span className="file-pane-placeholder-detail">
                    {name} · {formatFileSize(readState.document.meta.size)}
                  </span>
                </div>
              )}

            {(readState.status === "ready" || readState.status === "gone") &&
              readState.document.meta.kind === "image" && (
                <FileBlobImageViewer
                  key={`${absolutePath}:${readState.document.readAt}`}
                  name={name}
                  document={readState.document}
                  dataSlot="file-pane-image"
                />
              )}

            {isTextReady &&
              (mode === "diff" && canShowDiffToggle ? (
                renderDiffContent && diffContext ? (
                  renderDiffContent({
                    environmentId: diffContext.environmentId,
                    rootHandle: diffContext.rootHandle,
                    path,
                    revision: diffContext.revision,
                    change,
                    justWrittenRanges,
                    highlightClient,
                  })
                ) : (
                  <div
                    role="status"
                    className="file-pane-placeholder"
                    data-slot="file-pane-diff-fallback"
                  >
                    <span className="file-pane-placeholder-title">Diff view unavailable</span>
                    <span className="file-pane-placeholder-detail">
                      Switch back to File view to read the current file contents.
                    </span>
                  </div>
                )
              ) : isMarkdownReady && markdownMode === "preview" ? (
                <MarkdownPreview
                  path={path}
                  text={readState.document.text ?? ""}
                  sensitive={readState.document.meta.sensitive}
                  onOpenFileLink={onOpenFileLink}
                  highlightClient={highlightClient}
                />
              ) : (
                <CodeLineViewer
                  path={path}
                  text={readState.document.text ?? ""}
                  lines={readState.document.lines ?? []}
                  gone={isGone}
                  sensitive={readState.document.meta.sensitive}
                  justWrittenRanges={justWrittenRanges}
                  highlightClient={highlightClient}
                />
              ))}
          </div>
        </section>
      </ContextMenuTrigger>
      <ContextMenuContent>
        <FilePaneMenuItems parts={CONTEXT_PARTS} {...menuProps} />
      </ContextMenuContent>
    </ContextMenu>
  );
}

import { isMarkdownPath, type LineRange } from "@sigo/code-view";
import type { FilesChangeEntry } from "@sigo/files/contract";
import {
  useState,
  type CSSProperties,
  type PointerEvent as ReactPointerEvent,
  type ReactNode,
  type RefObject,
} from "react";

import { buildFileActionMenuItems } from "./file-actions-menu.tsx";
import type { FileDiffViewState } from "./file-diff-query.ts";
import { FilePeekBody } from "./file-peek-body.tsx";
import { FilePeekFooter, FilePeekHeader } from "./file-peek-chrome.tsx";
import { computeFooterInfo, type FilePeekTextViewerProps } from "./file-peek-text.tsx";
import { splitPathNameAndDir, type FileReadViewState } from "./file-read-query.ts";
import {
  computeFileStatusStrip,
  FileViewModeTabs,
  type FileStatusStrip,
} from "./file-view-shared.tsx";
import type { SyntaxHighlightClient } from "./syntax-highlight-client.ts";

export { FilePeekPlainTextViewer, type FilePeekTextViewerProps } from "./file-peek-text.tsx";

// Peek sheet view (Decision 0081, FilePeek & FilePeekWide boards, SIGO-421):
// renders header/status/footer immediately from first metadata frame, plain virtualized lines (with a clean
// `renderTextContent` slot for SIGO-424 syntax highlighting/Markdown and SIGO-428 diff), fitted non-upscaled
// image preview via object URL (SVG strictly as <img>, never inlined), binary metadata-only state,
// loading skeletons, deleted (`gone`) retention notice, and oversized truncation notice.

export type MarkdownViewMode = "preview" | "source";
export type FilePeekViewMode = "file" | "diff";

export type FilePeekStatusStrip = FileStatusStrip;

export interface FilePeekSheetProps {
  readonly path: string;
  readonly rootName: string;
  readonly readState: FileReadViewState;
  readonly computerName?: string | undefined;
  readonly isRemoteComputer: boolean;
  /** True ONLY when running on Desktop Host against this local computer (gates Open in editor & Reveal in Finder). */
  readonly canOpenLocally?: boolean | undefined;
  /** False when File pane pinning is release-gated off (defaults to `true`). */
  readonly canOpenAsPane?: boolean | undefined;
  /** Display name of the last focused terminal (shown on Send button and Insert path menu item). */
  readonly targetTerminalName?: string | undefined;
  readonly canInsertPath?: boolean | undefined;
  readonly sendingSelection?: boolean | undefined;
  readonly onClose: () => void;
  readonly onPeek?: (() => void) | undefined;
  readonly onOpenAsPane?: (() => void) | undefined;
  readonly onOpenFileLink?: ((targetPath: string) => void) | undefined;
  readonly onInsertPath?: (() => void) | undefined;
  readonly onCopyPath?: (() => void) | undefined;
  readonly onCopyRelativePath?: (() => void) | undefined;
  readonly onOpenInEditor?: (() => void) | undefined;
  readonly onRevealInFinder?: (() => void) | undefined;
  readonly onMoreMenuOpenChange?: ((open: boolean) => void) | undefined;
  /** Optional left-edge drag handler; receives delta width relative to drag start. */
  readonly onDragResizeStart?: ((event: ReactPointerEvent<HTMLDivElement>) => void) | undefined;
  readonly draggingResize?: boolean | undefined;
  /** Optional header pointer-drag handler to pin Peek onto the pane grid (Decision 0081, SIGO-432). */
  readonly onHeaderDragStart?: ((event: ReactPointerEvent<HTMLElement>) => void) | undefined;
  readonly draggingHeader?: boolean | undefined;
  /** Optional viewer slot for SIGO-428 (Diff) or custom viewers. */
  readonly renderTextContent?: ((props: FilePeekTextViewerProps) => ReactNode) | undefined;
  /** Optional header segmented tablist slot (overrides default Markdown Preview|Source tabs). */
  readonly headerTabs?: ReactNode | undefined;
  /** Optional custom status strip override (SIGO-429 fromTerminal, SIGO-430 live agent strip). */
  readonly statusStrip?: FilePeekStatusStrip | undefined;
  /** Optional initial Markdown view mode (defaults to `"preview"`). */
  readonly defaultMarkdownView?: MarkdownViewMode | undefined;
  /** Optional working-tree change entry for this file (supplies `+N −M` counts and enables `File | Diff`). */
  readonly changeEntry?: FilesChangeEntry | undefined;
  /** Optional `file.diff` query state for rendering the Diff tab (SIGO-428). */
  readonly diffState?: FileDiffViewState | undefined;
  /** Initial view mode for changed files (`"diff"` when opened from Changed files only). */
  readonly defaultView?: FilePeekViewMode | undefined;
  /** Optional controlled view mode (`"file" | "diff"`). */
  readonly viewMode?: FilePeekViewMode | undefined;
  /** Fired when the user toggles between `File` and `Diff` tabs. */
  readonly onViewModeChange?: ((mode: FilePeekViewMode) => void) | undefined;
  /** Optional syntax highlight client override (defaults to shared browser Web Worker). */
  readonly highlightClient?: SyntaxHighlightClient | undefined;
  /** Optional Stage 5 viewer annotations (selection, agent just-written lines, target line). */
  readonly selectedRange?: LineRange | null | undefined;
  readonly onLinePointerDown?: ((lineNumber: number, shiftKey: boolean) => void) | undefined;
  readonly onLinePointerEnter?: ((lineNumber: number) => void) | undefined;
  readonly onSendSelection?: (() => void) | undefined;
  readonly onCopySelection?: (() => void) | undefined;
  readonly onSendHoverChange?: ((hovered: boolean) => void) | undefined;
  readonly justWrittenRanges?: readonly LineRange[] | undefined;
  readonly targetLine?: number | null | undefined;
  readonly sheetRef?: RefObject<HTMLElement | null> | undefined;
  readonly overlayMode?: "fixed" | "inline" | undefined;
  readonly style?: CSSProperties | undefined;
  readonly nowMs?: number | undefined;
}

export function FilePeekSheet({
  path,
  rootName,
  readState,
  computerName,
  isRemoteComputer,
  canOpenLocally,
  canOpenAsPane = true,
  targetTerminalName,
  canInsertPath = false,
  sendingSelection = false,
  onClose,
  onPeek,
  onOpenAsPane,
  onOpenFileLink,
  onInsertPath,
  onCopyPath,
  onCopyRelativePath,
  onOpenInEditor,
  onRevealInFinder,
  onMoreMenuOpenChange,
  onDragResizeStart,
  draggingResize,
  onHeaderDragStart,
  draggingHeader,
  renderTextContent,
  headerTabs,
  statusStrip: statusStripOverride,
  defaultMarkdownView = "preview",
  changeEntry,
  diffState,
  defaultView = "file",
  viewMode: controlledViewMode,
  onViewModeChange,
  highlightClient,
  selectedRange,
  onLinePointerDown,
  onLinePointerEnter,
  onSendSelection,
  onCopySelection,
  onSendHoverChange,
  justWrittenRanges,
  targetLine,
  sheetRef,
  overlayMode = "inline",
  style,
  nowMs,
}: FilePeekSheetProps) {
  const [imageDims, setImageDims] = useState<{
    readonly path: string;
    readonly width: number;
    readonly height: number;
  } | null>(null);
  const [markdownViewState, setMarkdownViewState] = useState<{
    readonly path: string;
    readonly mode: MarkdownViewMode;
  } | null>(null);
  const [codeScroll, setCodeScroll] = useState<{
    readonly top: number;
    readonly height: number | undefined;
  }>({ top: 0, height: undefined });
  const [uncontrolledViewState, setUncontrolledViewState] = useState<{
    readonly key: string;
    readonly mode: FilePeekViewMode;
  } | null>(null);

  const { name, dir } = splitPathNameAndDir(path, rootName);
  const meta = readState.meta;
  const isGone = readState.status === "gone";
  const isDeletedChange =
    changeEntry?.status === "deleted" ||
    (diffState?.status === "ready" && diffState.diff.meta.status === "deleted");
  const isBinary =
    meta?.kind === "binary" ||
    changeEntry?.binary === true ||
    (diffState?.status === "ready" && diffState.diff.meta.binary);
  const isImage = meta?.kind === "image";
  const isOversized =
    Boolean(meta?.truncated) || (diffState?.status === "ready" && diffState.diff.meta.oversized);
  const canPin =
    canOpenAsPane && !isGone && !isBinary && !(isDeletedChange && readState.status === "error");
  const localActionsAllowed = canOpenLocally ?? !isRemoteComputer;

  const isChanged =
    Boolean(changeEntry) ||
    (diffState?.status === "ready" && diffState.diff.meta.status !== "unchanged");
  const canShowDiff =
    isChanged &&
    !isGone &&
    !isBinary &&
    !isImage &&
    !isOversized &&
    (readState.status === "ready" ||
      (readState.status === "error" && isDeletedChange) ||
      diffState?.status === "ready" ||
      (defaultView === "diff" && diffState !== undefined && diffState.status !== "idle"));

  const viewStateKey = `${path}\0${defaultView}`;
  const fallbackDefaultView: FilePeekViewMode =
    defaultView === "diff" || (isDeletedChange && readState.status === "error") ? "diff" : "file";
  const resolvedViewMode: FilePeekViewMode = !canShowDiff
    ? "file"
    : controlledViewMode !== undefined
      ? controlledViewMode
      : uncontrolledViewState?.key === viewStateKey
        ? uncontrolledViewState.mode
        : fallbackDefaultView;

  const isDiffActive = canShowDiff && resolvedViewMode === "diff" && diffState !== undefined;
  const isMarkdownReady =
    readState.status === "ready" &&
    readState.document.meta.kind === "text" &&
    !readState.document.meta.truncated &&
    isMarkdownPath(path);
  const markdownMode: MarkdownViewMode =
    markdownViewState?.path === path ? markdownViewState.mode : defaultMarkdownView;
  const showingCodeViewer =
    !isDiffActive &&
    (readState.status === "ready" || readState.status === "gone") &&
    readState.document.meta.kind === "text" &&
    !renderTextContent &&
    !(isMarkdownReady && markdownMode === "preview");
  const strip = computeFileStatusStrip(readState, statusStripOverride, nowMs);
  const activeImageDims = imageDims?.path === path ? imageDims : null;
  const footerInfo = computeFooterInfo(path, readState, computerName, activeImageDims);
  const moreMenuItems = buildFileActionMenuItems({
    surface: "peek",
    entryKind: "file",
    fileKind: meta?.kind,
    gone: isGone,
    canOpenLocally: localActionsAllowed,
    canOpenAsPane,
    targetTerminalName,
    canInsertPath,
  });

  const diffCounts: { readonly added: number; readonly removed: number } | null = (() => {
    if (!canShowDiff) return null;
    if (
      diffState?.status === "ready" &&
      !diffState.diff.meta.binary &&
      !diffState.diff.meta.oversized
    ) {
      return { added: diffState.diff.meta.added, removed: diffState.diff.meta.removed };
    }
    if (changeEntry && changeEntry.added !== null && changeEntry.removed !== null) {
      return { added: changeEntry.added, removed: changeEntry.removed };
    }
    return null;
  })();

  function selectViewMode(nextMode: FilePeekViewMode): void {
    if (controlledViewMode === undefined) {
      setUncontrolledViewState({ key: viewStateKey, mode: nextMode });
    }
    onViewModeChange?.(nextMode);
  }

  const effectiveHeaderTabs = headerTabs ?? (
    <FileViewModeTabs
      dataSlot="file-peek-tabs"
      isMarkdownReady={isMarkdownReady}
      canShowDiff={canShowDiff}
      isDiffActive={isDiffActive}
      markdownMode={markdownMode}
      onSelectFile={() => selectViewMode("file")}
      onSelectDiff={() => selectViewMode("diff")}
      onSelectMarkdownMode={(next) => setMarkdownViewState({ path, mode: next })}
    />
  );

  return (
    <section
      ref={sheetRef}
      role="dialog"
      aria-modal="false"
      aria-label={`${name} peek`}
      tabIndex={-1}
      data-slot="file-peek"
      data-state="open"
      data-overlay={overlayMode}
      data-peek-status={readState.status}
      data-peek-kind={meta?.kind}
      data-peek-view={isDiffActive ? "diff" : "file"}
      className="file-peek-sheet"
      style={style}
    >
      {onDragResizeStart && (
        <div
          aria-hidden="true"
          className="file-peek-resize-handle"
          data-slot="file-peek-resize"
          data-dragging={draggingResize || undefined}
          onPointerDown={onDragResizeStart}
        />
      )}

      <FilePeekHeader
        name={name}
        dir={dir}
        isGone={isGone}
        canPin={canPin}
        diffCounts={diffCounts}
        headerTabs={effectiveHeaderTabs}
        moreMenuItems={moreMenuItems}
        moreMenuHandlers={{
          onPeek,
          onOpenAsPane,
          onInsertPath,
          onCopyPath,
          onCopyRelativePath,
          onOpenInEditor,
          onRevealInFinder,
        }}
        onMoreMenuOpenChange={onMoreMenuOpenChange}
        onOpenAsPane={onOpenAsPane}
        onClose={onClose}
        onHeaderDragStart={onHeaderDragStart}
        draggingHeader={draggingHeader}
      />

      {strip && (
        <p role="status" className="file-peek-strip" data-slot="file-peek-strip">
          {strip.live && <span aria-hidden="true" className="file-peek-strip-live-dot" />}
          <span className="file-peek-strip-text">{strip.text}</span>
          {strip.right && <span className="file-peek-strip-right">{strip.right}</span>}
        </p>
      )}

      <FilePeekBody
        path={path}
        name={name}
        readState={readState}
        isGone={isGone}
        isDiffActive={isDiffActive}
        diffState={diffState}
        isMarkdownReady={isMarkdownReady}
        markdownMode={markdownMode}
        localActionsAllowed={localActionsAllowed}
        showingCodeViewer={showingCodeViewer}
        selectedRange={selectedRange}
        justWrittenRanges={justWrittenRanges}
        targetLine={targetLine}
        highlightClient={highlightClient}
        targetTerminalName={targetTerminalName}
        canInsertPath={canInsertPath}
        sendingSelection={sendingSelection}
        codeScroll={codeScroll}
        onRevealInFinder={onRevealInFinder}
        onCopyPath={onCopyPath}
        onLinePointerDown={onLinePointerDown}
        onLinePointerEnter={onLinePointerEnter}
        onSendSelection={onSendSelection}
        onCopySelection={onCopySelection}
        onSendHoverChange={onSendHoverChange}
        onScrollChange={(top, height) => setCodeScroll({ top, height })}
        onDimensions={(dims) => setImageDims(dims ? { path, ...dims } : null)}
        onOpenFileLink={onOpenFileLink}
        renderTextContent={renderTextContent}
      />

      <FilePeekFooter canPin={canPin} footerInfo={footerInfo} />
    </section>
  );
}

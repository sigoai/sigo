import { isMarkdownPath, type LineRange } from "@sigo/code-view";
import type { FilesChangeEntry, FilesFileReadMeta } from "@sigo/files/contract";
import { useVirtualizer } from "@tanstack/react-virtual";
import {
  useRef,
  useState,
  type CSSProperties,
  type PointerEvent as ReactPointerEvent,
  type ReactNode,
  type RefObject,
} from "react";

import { CodeLineViewer } from "./code-line-viewer.tsx";
import { buildFileActionMenuItems, FilePeekMoreMenu } from "./file-actions-menu.tsx";
import type { FileDiffViewState } from "./file-diff-query.ts";
import { FileDiffCounts, FileDiffView } from "./file-diff-view.tsx";
import {
  detectLanguageLabel,
  formatFileSize,
  formatImageFormatLabel,
  splitPathNameAndDir,
  type FileReadViewState,
} from "./file-read-query.ts";
import { FileSelectionToolbar } from "./file-selection-toolbar.tsx";
import {
  computeFileStatusStrip,
  FileBlobImageViewer,
  FileLoadingSkeleton,
  FileViewModeTabs,
  type FileStatusStrip,
} from "./file-view-shared.tsx";
import { MarkdownPreview } from "./markdown-preview.tsx";
import type { SyntaxHighlightClient } from "./syntax-highlight-client.ts";

// Peek sheet view (Decision 0081, FilePeek & FilePeekWide boards, SIGO-421):
// renders header/status/footer immediately from first metadata frame, plain virtualized lines (with a clean
// `renderTextContent` slot for SIGO-424 syntax highlighting/Markdown and SIGO-428 diff), fitted non-upscaled
// image preview via object URL (SVG strictly as <img>, never inlined), binary metadata-only state,
// loading skeletons, deleted (`gone`) retention notice, and oversized truncation notice.

const LINE_HEIGHT = 20;

/** Extension point for SIGO-424 (Shiki syntax highlighting & Markdown preview) and SIGO-428 (Diff). */
export interface FilePeekTextViewerProps {
  readonly path: string;
  readonly meta: FilesFileReadMeta;
  readonly text: string;
  readonly lines: readonly string[];
  readonly gone: boolean;
  readonly onOpenFileLink?: ((targetPath: string) => void) | undefined;
  readonly highlightClient?: SyntaxHighlightClient | undefined;
}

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

function FileHeaderIcon() {
  return (
    <svg
      width={16}
      height={16}
      viewBox="0 0 16 16"
      fill="none"
      stroke="currentColor"
      strokeWidth={1.25}
      strokeLinejoin="round"
      aria-hidden="true"
      className="file-peek-file-icon"
    >
      <path d="M4 2.5h5l3 3V13a.5.5 0 01-.5.5h-7A.5.5 0 014 13z" />
      <path d="M9 2.5v3h3" />
    </svg>
  );
}

function MoreActionsIcon() {
  return (
    <svg width={16} height={16} viewBox="0 0 16 16" fill="currentColor" aria-hidden="true">
      <circle cx="3.5" cy="8" r="1.1" />
      <circle cx="8" cy="8" r="1.1" />
      <circle cx="12.5" cy="8" r="1.1" />
    </svg>
  );
}

function ClosePeekIcon() {
  return (
    <svg
      width={14}
      height={14}
      viewBox="0 0 16 16"
      fill="none"
      stroke="currentColor"
      strokeWidth={1.5}
      strokeLinecap="round"
      aria-hidden="true"
    >
      <path d="M4 4l8 8M12 4l-8 8" />
    </svg>
  );
}

/** Virtualized plain-text line viewer (default text body until SIGO-424 plugs in Shiki highlighting). */
export function FilePeekPlainTextViewer({
  lines,
  gone,
}: {
  readonly lines: readonly string[];
  readonly gone: boolean;
}) {
  const scrollRef = useRef<HTMLDivElement>(null);

  // oxlint-disable-next-line react-hooks-js/incompatible-library, react/incompatible-library -- TanStack Virtual useVirtualizer returns non-memoizable helpers and is not passed to memoized children
  const virtualizer = useVirtualizer({
    count: lines.length,
    getScrollElement: () => scrollRef.current,
    estimateSize: () => LINE_HEIGHT,
    overscan: 16,
  });

  const virtualItems = virtualizer.getVirtualItems();
  const renderedItems =
    virtualItems.length > 0
      ? virtualItems
      : lines.slice(0, 120).map((_, index) => ({
          index,
          start: index * LINE_HEIGHT,
          key: index,
        }));

  return (
    <div
      ref={scrollRef}
      role="region"
      aria-label="File content"
      className="file-peek-code-scroll"
      data-slot="file-peek-code"
    >
      <div
        className="file-peek-code-canvas"
        style={{ height: Math.max(virtualizer.getTotalSize(), renderedItems.length * LINE_HEIGHT) }}
      >
        {renderedItems.map((item) => {
          const text = lines[item.index] ?? "";
          return (
            <div
              key={item.key}
              className="file-peek-code-line"
              data-gone={gone || undefined}
              style={{ top: item.start }}
            >
              <span aria-hidden="true" className="file-peek-line-num">
                {item.index + 1}
              </span>
              <span aria-hidden="true" className="file-peek-line-sign">
                {" "}
              </span>
              <span className="file-peek-line-text">{text || " "}</span>
            </div>
          );
        })}
      </div>
    </div>
  );
}

function computeFooterInfo(
  path: string,
  readState: FileReadViewState,
  computerName: string | undefined,
  imageDims: { readonly width: number; readonly height: number } | null,
): string {
  const meta = readState.meta;
  if (readState.status === "loading" && !meta) {
    return computerName ? `Reading from ${computerName}` : "Reading from this computer";
  }
  if (!meta) return "";
  if (meta.kind === "binary") {
    return `Binary · ${formatFileSize(meta.size)}`;
  }
  if (meta.kind === "image") {
    const fmt = formatImageFormatLabel(meta.mime);
    const sizeLabel = formatFileSize(meta.size);
    return imageDims
      ? `${fmt} · ${imageDims.width} × ${imageDims.height} · ${sizeLabel}`
      : `${fmt} · ${sizeLabel}`;
  }
  const lang = detectLanguageLabel(path, meta.mime);
  if (meta.truncated) {
    return `${lang} · ${formatFileSize(meta.size)}`;
  }
  if (readState.status === "loading") {
    return computerName ? `Reading from ${computerName}` : "Reading from this computer";
  }
  const lineCount = meta.lineCount ?? readState.document?.lines?.length ?? 0;
  return `${lang} · ${lineCount.toLocaleString("en-US")} ${lineCount === 1 ? "line" : "lines"}`;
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

      <header
        data-slot="file-peek-header"
        data-draggable-pin={(canPin && Boolean(onHeaderDragStart)) || undefined}
        data-dragging-pin={draggingHeader || undefined}
        className="file-peek-header"
        onPointerDown={canPin ? onHeaderDragStart : undefined}
      >
        <FileHeaderIcon />
        <div className="file-peek-heading">
          <h2 className="file-peek-name" data-gone={isGone || undefined}>
            {name}
          </h2>
          <span className="file-peek-dir" title={dir}>
            {dir}
          </span>
        </div>

        {diffCounts && <FileDiffCounts added={diffCounts.added} removed={diffCounts.removed} />}

        {effectiveHeaderTabs}

        {canPin && (
          <button
            type="button"
            title="Open as pane ↵"
            className="file-peek-pin-btn"
            onClick={onOpenAsPane}
          >
            Open as pane
            <kbd className="file-peek-kbd-inline">↵</kbd>
          </button>
        )}

        <FilePeekMoreMenu
          name={name}
          items={moreMenuItems}
          onOpenChange={onMoreMenuOpenChange}
          handlers={{
            onPeek,
            onOpenAsPane,
            onInsertPath,
            onCopyPath,
            onCopyRelativePath,
            onOpenInEditor,
            onRevealInFinder,
          }}
          trigger={
            <button
              type="button"
              aria-label="More actions"
              title="Copy path, Open in editor, Reveal in Finder"
              className="file-peek-icon-btn"
            >
              <MoreActionsIcon />
            </button>
          }
        />

        <button
          type="button"
          aria-label="Close peek"
          title="Close Esc"
          className="file-peek-icon-btn"
          onClick={onClose}
        >
          <ClosePeekIcon />
        </button>
      </header>

      {strip && (
        <p role="status" className="file-peek-strip" data-slot="file-peek-strip">
          {strip.live && <span aria-hidden="true" className="file-peek-strip-live-dot" />}
          <span className="file-peek-strip-text">{strip.text}</span>
          {strip.right && <span className="file-peek-strip-right">{strip.right}</span>}
        </p>
      )}

      <div className="file-peek-body">
        {isDiffActive && diffState ? (
          <FileDiffView
            path={path}
            diffState={diffState}
            fileText={readState.document?.text}
            sensitive={meta?.sensitive}
            selectedRange={selectedRange}
            justWrittenRanges={justWrittenRanges}
            targetLine={targetLine}
            highlightClient={highlightClient}
          />
        ) : (
          <>
            {readState.status === "loading" && <FileLoadingSkeleton dataSlot="file-peek-loading" />}

            {readState.status === "error" && (
              <div role="status" className="file-peek-binary" data-slot="file-peek-error">
                <span className="file-peek-binary-title">{readState.error.message}</span>
                <span className="file-peek-binary-meta">{path}</span>
              </div>
            )}

            {(readState.status === "ready" || readState.status === "gone") &&
              readState.document.meta.kind === "binary" && (
                <div role="status" className="file-peek-binary" data-slot="file-peek-binary">
                  <span className="file-peek-binary-title">Binary file, no preview</span>
                  <span className="file-peek-binary-meta">
                    {name} · {formatFileSize(readState.document.meta.size)}
                  </span>
                  <div className="file-peek-binary-actions">
                    {localActionsAllowed && (
                      <button
                        type="button"
                        className="file-peek-quiet-btn"
                        onClick={onRevealInFinder}
                      >
                        Reveal in Finder
                      </button>
                    )}
                    <button type="button" className="file-peek-quiet-btn" onClick={onCopyPath}>
                      Copy path
                    </button>
                  </div>
                </div>
              )}

            {(readState.status === "ready" || readState.status === "gone") &&
              readState.document.meta.kind === "image" && (
                <FileBlobImageViewer
                  key={`${path}:${readState.document.readAt}`}
                  name={name}
                  document={readState.document}
                  dataSlot="file-peek-image"
                  onDimensions={(dims) => setImageDims(dims ? { path, ...dims } : null)}
                />
              )}

            {(readState.status === "ready" || readState.status === "gone") &&
              readState.document.meta.kind === "text" &&
              (renderTextContent ? (
                renderTextContent({
                  path,
                  meta: readState.document.meta,
                  text: readState.document.text ?? "",
                  lines: readState.document.lines ?? [],
                  gone: isGone,
                  onOpenFileLink,
                  highlightClient,
                })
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
                  selectedRange={selectedRange}
                  justWrittenRanges={justWrittenRanges}
                  targetLine={targetLine}
                  highlightClient={highlightClient}
                  onLinePointerDown={onLinePointerDown}
                  onLinePointerEnter={onLinePointerEnter}
                  onScrollChange={(top, height) => setCodeScroll({ top, height })}
                />
              ))}

            {showingCodeViewer && selectedRange && onSendSelection && onCopySelection && (
              <FileSelectionToolbar
                path={path}
                range={selectedRange}
                targetTerminalName={targetTerminalName}
                canSend={canInsertPath}
                sending={sendingSelection}
                scrollTop={codeScroll.top}
                viewportHeight={codeScroll.height}
                onSend={onSendSelection}
                onCopy={onCopySelection}
                onSendHoverChange={onSendHoverChange}
              />
            )}
          </>
        )}
      </div>

      <footer className="file-peek-footer" data-slot="file-peek-footer">
        <span className="file-peek-hint">
          <kbd className="file-peek-hint-kbd">Esc</kbd>
          Close
        </span>
        {canPin && (
          <span className="file-peek-hint">
            <kbd className="file-peek-hint-kbd">↵</kbd>
            Open as pane
          </span>
        )}
        <span className="file-peek-hint">
          <kbd className="file-peek-hint-kbd">↑ ↓</kbd>
          Browse files
        </span>
        <span className="file-peek-footer-spacer" />
        <span className="file-peek-info">{footerInfo}</span>
      </footer>
    </section>
  );
}

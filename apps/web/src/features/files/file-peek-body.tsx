import type { LineRange } from "@sigo/code-view";
import type { ReactNode } from "react";

import { CodeLineViewer } from "./code-line-viewer.tsx";
import type { FileDiffViewState } from "./file-diff-query.ts";
import { FileDiffView } from "./file-diff-view.tsx";
import type { FilePeekTextViewerProps } from "./file-peek-text.tsx";
import type { FileReadViewState } from "./file-read-query.ts";
import { formatFileSize } from "./file-read-query.ts";
import { FileSelectionToolbar } from "./file-selection-toolbar.tsx";
import { FileBlobImageViewer, FileLoadingSkeleton } from "./file-view-shared.tsx";
import { MarkdownPreview } from "./markdown-preview.tsx";
import type { SyntaxHighlightClient } from "./syntax-highlight-client.ts";

export interface FilePeekBodyProps {
  readonly path: string;
  readonly name: string;
  readonly readState: FileReadViewState;
  readonly isGone: boolean;
  readonly isDiffActive: boolean;
  readonly diffState: FileDiffViewState | undefined;
  readonly isMarkdownReady: boolean;
  readonly markdownMode: "preview" | "source";
  readonly localActionsAllowed: boolean;
  readonly showingCodeViewer: boolean;
  readonly selectedRange: LineRange | null | undefined;
  readonly justWrittenRanges: readonly LineRange[] | undefined;
  readonly targetLine: number | null | undefined;
  readonly highlightClient: SyntaxHighlightClient | undefined;
  readonly targetTerminalName: string | undefined;
  readonly canInsertPath: boolean;
  readonly sendingSelection: boolean;
  readonly codeScroll: { readonly top: number; readonly height: number | undefined };
  readonly onRevealInFinder: (() => void) | undefined;
  readonly onCopyPath: (() => void) | undefined;
  readonly onLinePointerDown: ((lineNumber: number, shiftKey: boolean) => void) | undefined;
  readonly onLinePointerEnter: ((lineNumber: number) => void) | undefined;
  readonly onSendSelection: (() => void) | undefined;
  readonly onCopySelection: (() => void) | undefined;
  readonly onSendHoverChange: ((hovered: boolean) => void) | undefined;
  readonly onScrollChange: (top: number, height: number | undefined) => void;
  readonly onDimensions: (dims: { readonly width: number; readonly height: number } | null) => void;
  readonly onOpenFileLink: ((targetPath: string) => void) | undefined;
  readonly renderTextContent: ((props: FilePeekTextViewerProps) => ReactNode) | undefined;
}

export function FilePeekBody(props: FilePeekBodyProps) {
  const {
    path,
    name,
    readState,
    isGone,
    isDiffActive,
    diffState,
    isMarkdownReady,
    markdownMode,
    localActionsAllowed,
    showingCodeViewer,
    selectedRange,
    justWrittenRanges,
    targetLine,
    highlightClient,
    targetTerminalName,
    canInsertPath,
    sendingSelection,
    codeScroll,
    onRevealInFinder,
    onCopyPath,
    onLinePointerDown,
    onLinePointerEnter,
    onSendSelection,
    onCopySelection,
    onSendHoverChange,
    onScrollChange,
    onDimensions,
    onOpenFileLink,
    renderTextContent,
  } = props;

  return (
    <div className="file-peek-body">
      {isDiffActive && diffState ? (
        <FileDiffView
          path={path}
          diffState={diffState}
          fileText={readState.document?.text}
          sensitive={readState.meta?.sensitive}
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
                onDimensions={onDimensions}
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
                onScrollChange={onScrollChange}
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
  );
}

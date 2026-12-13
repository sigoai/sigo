import type { FilesChangeEntry } from "@sigo/files/contract";
import type { CSSProperties, PointerEvent as ReactPointerEvent, ReactNode, RefObject } from "react";

import { PeekPaneDropPreview } from "../workbench/peek/peek-pane-drop-preview.tsx";
import type { FileDiffViewState } from "./file-diff-query.ts";
import type { FilePeekTarget } from "./file-peek-state.ts";
import {
  FilePeekSheet,
  type FilePeekTextViewerProps,
  type FilePeekViewMode,
} from "./file-peek-view.tsx";
import type { FileReadViewState } from "./file-read-query.ts";
import type { useCodeLineSelection } from "./file-selection-toolbar.tsx";

interface FilePeekOverlaySheetProps {
  readonly sheetRef: RefObject<HTMLElement | null>;
  readonly target: FilePeekTarget;
  readonly readState: FileReadViewState;
  readonly changeEntry: FilesChangeEntry | undefined;
  readonly diffState: FileDiffViewState;
  readonly defaultView: FilePeekViewMode;
  readonly activeViewMode: FilePeekViewMode;
  readonly onViewModeChange: (mode: FilePeekViewMode) => void;
  readonly canOpenLocally: boolean;
  readonly onOpenAsPane: (() => void) | undefined;
  readonly targetTerminalName: string | undefined;
  readonly canInsertPath: boolean;
  readonly sendingSelection: boolean;
  readonly selection: ReturnType<typeof useCodeLineSelection>;
  readonly onSendSelection: () => void;
  readonly onCopySelection: () => void;
  readonly onClose: () => void;
  readonly onFocus: () => void;
  readonly onHeaderDragStart: ((event: ReactPointerEvent<HTMLElement>) => void) | undefined;
  readonly draggingHeader: boolean;
  readonly onOpenFileLink: (targetPath: string) => void;
  readonly onMoreMenuOpenChange: (open: boolean) => void;
  readonly onInsertPath: () => void;
  readonly onCopyPath: () => void;
  readonly onCopyRelativePath: () => void;
  readonly onOpenInEditor: (() => void) | undefined;
  readonly onRevealInFinder: (() => void) | undefined;
  readonly onDragResizeStart: ((event: ReactPointerEvent<HTMLDivElement>) => void) | undefined;
  readonly draggingResize: boolean;
  readonly renderTextContent: ((props: FilePeekTextViewerProps) => ReactNode) | undefined;
  readonly statusStrip: import("./file-view-shared.tsx").FileStatusStrip | undefined;
  readonly justWrittenRanges: readonly import("@sigo/code-view").LineRange[] | undefined;
  readonly paneDropTarget: Parameters<typeof PeekPaneDropPreview>[0]["target"];
  readonly style: CSSProperties;
}

export function FilePeekOverlaySheet({
  sheetRef,
  target,
  readState,
  changeEntry,
  diffState,
  defaultView,
  activeViewMode,
  onViewModeChange,
  canOpenLocally,
  onOpenAsPane,
  targetTerminalName,
  canInsertPath,
  sendingSelection,
  selection,
  onSendSelection,
  onCopySelection,
  onClose,
  onFocus,
  onHeaderDragStart,
  draggingHeader,
  onOpenFileLink,
  onMoreMenuOpenChange,
  onInsertPath,
  onCopyPath,
  onCopyRelativePath,
  onOpenInEditor,
  onRevealInFinder,
  onDragResizeStart,
  draggingResize,
  renderTextContent,
  statusStrip,
  justWrittenRanges,
  paneDropTarget,
  style,
}: FilePeekOverlaySheetProps) {
  const fromTerminalStrip =
    target.origin === "terminal" && readState.status !== "gone" && !readState.meta?.truncated
      ? {
          live: false,
          text: target.sourceTerminalTitle
            ? `Opened from ${target.sourceTerminalTitle}`
            : "Opened from terminal",
          ...(target.targetLine !== undefined
            ? { right: `Line ${target.targetLine.toLocaleString("en-US")}` }
            : {}),
        }
      : undefined;

  return (
    <>
      <PeekPaneDropPreview target={paneDropTarget} slot="file-peek-pin-drop" />
      <FilePeekSheet
        sheetRef={sheetRef}
        overlayMode="fixed"
        path={target.path}
        rootName={target.rootName}
        readState={readState}
        changeEntry={changeEntry}
        diffState={diffState}
        defaultView={defaultView}
        defaultMarkdownView={target.targetLine !== undefined ? "source" : "preview"}
        viewMode={activeViewMode}
        onViewModeChange={onViewModeChange}
        targetLine={target.targetLine}
        computerName={target.computerName}
        isRemoteComputer={target.isRemoteComputer}
        canOpenLocally={canOpenLocally}
        canOpenAsPane={Boolean(onOpenAsPane)}
        targetTerminalName={targetTerminalName}
        canInsertPath={canInsertPath}
        sendingSelection={sendingSelection}
        selectedRange={selection.range}
        onLinePointerDown={selection.onLinePointerDown}
        onLinePointerEnter={selection.onLinePointerEnter}
        onSendSelection={onSendSelection}
        onCopySelection={onCopySelection}
        onClose={onClose}
        onPeek={onFocus}
        onOpenAsPane={onOpenAsPane}
        onHeaderDragStart={onHeaderDragStart}
        draggingHeader={draggingHeader}
        onOpenFileLink={onOpenFileLink}
        onMoreMenuOpenChange={onMoreMenuOpenChange}
        onInsertPath={onInsertPath}
        onCopyPath={onCopyPath}
        onCopyRelativePath={onCopyRelativePath}
        onOpenInEditor={onOpenInEditor}
        onRevealInFinder={onRevealInFinder}
        onDragResizeStart={onDragResizeStart}
        draggingResize={draggingResize}
        renderTextContent={renderTextContent}
        statusStrip={statusStrip ?? fromTerminalStrip}
        justWrittenRanges={justWrittenRanges}
        style={style}
      />
    </>
  );
}

import type { FilesTreeModel } from "@sigo/files/client";
import type { FilesAgentWrite, FilesFileKind } from "@sigo/files/contract";
import { useFilesTreeState } from "@sigo/files/headless";
import type { TerminalReference } from "@sigo/terminals/contract";
import { useQueryClient } from "@tanstack/react-query";
import { useEffect, useRef, useState } from "react";

import { useDesktopBridge } from "../desktop/use-desktop-bridge.ts";
import { computerClient, environmentKey } from "../environment/environment-api.ts";
import { useFocusedTerminal } from "../workbench/focused-terminal.ts";
import { usePeekFocusRestore } from "../workbench/peek/use-peek-focus-restore.ts";
import { usePeekShell } from "../workbench/peek/use-peek-shell.ts";
import { getTerminalPaneTarget, highlightSendTarget } from "../workbench/terminal-pane-targets.ts";
import type { TerminalControlSnapshot } from "../workbench/terminal-session-types.ts";
import { useWorkbench } from "../workbench/workbench-context.ts";
import { useWorkbenchStores } from "../workbench/workbench-stores.tsx";
import { useLiveFileAgentWrite } from "./file-agent-write.ts";
import { type OpenFilePaneOptions } from "./file-pane-requests.ts";
import { FilePeekOverlaySheet } from "./file-peek-overlay-sheet.tsx";
import {
  clampPeekWidth,
  FILE_PEEK_MIN_REMAINING_GRID,
  FILE_PEEK_OUTSET_PX,
  readStoredPeekWidth,
  writeStoredPeekWidth,
  type FilePeekTarget,
} from "./file-peek-state.ts";
import type { FilePeekTextViewerProps, FilePeekViewMode } from "./file-peek-view.tsx";
import { useFileRead } from "./file-read-query.ts";
import { useCodeLineSelection } from "./file-selection-toolbar.tsx";
import { copyFileText } from "./file-view-shared.tsx";
import { getFilesChannelClient } from "./files-channel-registry.ts";
import { joinRootAndRelativePath } from "./files-send-to-terminal.ts";
import {
  refreshFilesAfterWatchReconnect,
  invalidateFilesQueriesOnWatchEvent,
  publishFilesWatchEvent,
} from "./files-watch.ts";
import { useFilePeekActions } from "./use-file-peek-actions.ts";
import { useFilePeekDiff } from "./use-file-peek-diff.ts";
import { useFilePeekKeyboard } from "./use-file-peek-keyboard.ts";

// Workbench Peek overlay (Decision 0081, FilePeek & FilePeekWide boards, SIGO-421):
// positions the transient Peek sheet over the pane grid without altering CSS grid tracks or terminal PTY sizes,
// enforces single-Peek focus/Esc/Space/click-outside rules, arrow-key tree browsing, and draggable remembered width.

export interface FilePeekOverlayProps {
  readonly target: FilePeekTarget | null;
  readonly model: FilesTreeModel;
  readonly railOpen: boolean;
  /** Optional explicit root handle currently watched by the Files rail (defaults to `model`'s active root). */
  readonly railActiveRootHandle?: string | null | undefined;
  readonly sidebarCollapsed: boolean;
  readonly onSelectPath: (path: string) => void;
  readonly onClose: () => void;
  /** False when Peek closes because a File pane was pinned (avoids stealing focus back to a terminal). */
  readonly restoreFocusOnClose?: boolean | undefined;
  /** Optional text viewer slot for SIGO-424 (syntax highlighting / Markdown) and SIGO-428 (Diff). */
  readonly renderTextContent?: ((props: FilePeekTextViewerProps) => React.ReactNode) | undefined;
  readonly onOpenAsPane?:
    | ((target: FilePeekTarget, options?: OpenFilePaneOptions, knownKind?: FilesFileKind) => void)
    | undefined;
}

export function FilePeekOverlay(props: FilePeekOverlayProps) {
  const { rememberFocusTarget, setCloseFocus } = usePeekFocusRestore(
    props.target !== null,
    props.restoreFocusOnClose,
  );

  if (!props.target) return null;
  return (
    <FilePeekOverlayOpen
      {...props}
      target={props.target}
      onMarkPinTransition={() => setCloseFocus(false)}
      onRememberFocusTarget={rememberFocusTarget}
      onCloseWithMode={(restoreTerminal, focusTarget) => {
        setCloseFocus(restoreTerminal, focusTarget);
        props.onClose();
      }}
    />
  );
}

function FilePeekOverlayOpen({
  target,
  model,
  railOpen,
  railActiveRootHandle,
  sidebarCollapsed,
  onSelectPath,
  onMarkPinTransition,
  onRememberFocusTarget,
  onCloseWithMode,
  renderTextContent,
  onOpenAsPane,
}: Omit<FilePeekOverlayProps, "target" | "onClose"> & {
  readonly target: FilePeekTarget;
  readonly onMarkPinTransition: () => void;
  readonly onRememberFocusTarget: (reference: TerminalReference) => void;
  readonly onCloseWithMode: (
    restoreTerminal: boolean,
    focusTarget?: TerminalReference | null,
  ) => void;
}) {
  const workbench = useWorkbench();
  const desktopBridge = useDesktopBridge();
  const stores = useWorkbenchStores();
  const focusedTerminal = useFocusedTerminal();
  const queryClient = useQueryClient();
  const [preferredWidth, setPreferredWidth] = useState<number>(readStoredPeekWidth);
  const [fallbackAgentWrite, setFallbackAgentWrite] = useState<{
    readonly key: string;
    readonly write: FilesAgentWrite | undefined;
  } | null>(null);

  const envClient = computerClient(workbench, target.environmentId);
  const channelClient = getFilesChannelClient(envClient, desktopBridge);
  const targetEnvironmentKey = environmentKey(envClient.target);
  const targetKey = `${targetEnvironmentKey}\0${target.rootHandle}\0${target.path}`;
  const treeRootHandle = useFilesTreeState(model, (state) => state.activeRoot?.handle);
  const activeRailRootHandle =
    railActiveRootHandle !== undefined ? railActiveRootHandle : treeRootHandle;
  const railWatchesTargetRoot = railOpen && activeRailRootHandle === target.rootHandle;
  const changeEntry = useFilesTreeState(model, (state) =>
    state.activeRoot?.handle === target.rootHandle
      ? state.changes?.entries.find((entry) => entry.path === target.path)
      : undefined,
  );

  const targetReference: TerminalReference | undefined = focusedTerminal
    ? {
        environmentId: focusedTerminal.environmentId,
        coreId: focusedTerminal.coreId,
        address: focusedTerminal.address,
      }
    : undefined;
  const targetTerminalHandle = getTerminalPaneTarget(stores, targetReference);
  const targetTerminalName =
    focusedTerminal?.title ?? targetTerminalHandle?.title ?? focusedTerminal?.address;
  const absolutePath = joinRootAndRelativePath(target.rootPath, target.path);
  const canOpenLocally =
    Boolean(desktopBridge?.files) && !target.isRemoteComputer && Boolean(absolutePath);

  const readState = useFileRead({
    enabled: true,
    client: channelClient,
    environmentKey: targetEnvironmentKey,
    rootHandle: target.rootHandle,
    path: target.path,
    revision: target.revision,
  });

  const lineCount =
    readState.status === "ready" || readState.status === "gone"
      ? (readState.document.lines?.length ?? 0)
      : 0;

  const selectionControlSnapshotRef = useRef<TerminalControlSnapshot | undefined>(undefined);
  const menuControlSnapshotRef = useRef<TerminalControlSnapshot | undefined>(undefined);
  const lastSentTargetRef = useRef<TerminalReference | null>(null);

  const selection = useCodeLineSelection({
    path: target.path,
    lineCount,
    onSelectionStarted: () => {
      selectionControlSnapshotRef.current = targetTerminalHandle?.getControlSnapshot();
    },
  });

  const {
    sendingSelection,
    handleSendSelection,
    handleCopySelection,
    handleInsertPath,
    handleOpenInEditor,
    handleRevealInFinder,
  } = useFilePeekActions({
    target,
    absolutePath,
    selection,
    readState,
    desktopBridge,
    stores,
    targetReference,
    targetTerminalHandle,
    onRememberFocusTarget,
    selectionControlSnapshotRef,
    menuControlSnapshotRef,
    lastSentTargetRef,
  });

  const viewKey = `${target.rootHandle}\0${target.path}\0${target.defaultView ?? "file"}`;
  const [viewSelection, setViewSelection] = useState<{
    readonly key: string;
    readonly mode: FilePeekViewMode;
  } | null>(null);
  const defaultView: FilePeekViewMode =
    target.defaultView === "diff" ||
    (changeEntry?.status === "deleted" && readState.status === "error")
      ? "diff"
      : "file";
  const activeViewMode: FilePeekViewMode =
    viewSelection?.key === viewKey ? viewSelection.mode : defaultView;

  const diffState = useFilePeekDiff({
    activeViewMode,
    client: channelClient,
    environmentKey: targetEnvironmentKey,
    rootHandle: target.rootHandle,
    path: target.path,
    revision: target.revision,
    readState,
    changeEntryBinary: changeEntry?.binary,
  });

  // Notify Host daemon while this file is open in Peek so remote 2 s polling watches it (ADR-0038, SIGO-427).
  useEffect(() => {
    return channelClient.trackOpenFile?.(target.rootHandle, target.path);
  }, [channelClient, target.rootHandle, target.path]);

  // Show Decision 0045 dashed frame on the target pane while a line selection is active in Peek (FilePeekWide `selection`).
  const hasSelection = selection.range !== null && activeViewMode !== "diff";
  const targetPaneId = focusedTerminal?.paneId ?? targetTerminalHandle?.paneId;
  const targetEnvId = targetReference?.environmentId;
  const targetCoreId = targetReference?.coreId;
  const targetAddress = targetReference?.address;
  useEffect(() => {
    if (!hasSelection || !targetEnvId || !targetCoreId || !targetAddress) return;
    return highlightSendTarget(stores, {
      paneId: targetPaneId,
      reference: { environmentId: targetEnvId, coreId: targetCoreId, address: targetAddress },
    });
  }, [hasSelection, targetPaneId, targetEnvId, targetCoreId, targetAddress, stores]);

  // Reset captured selection control snapshot whenever the peeked file changes.
  useEffect(() => {
    selectionControlSnapshotRef.current = undefined;
  }, [target.path]);

  // Keep live file updates and agent-write marks active when the Files rail is closed OR watching a different root.
  useEffect(() => {
    if (railWatchesTargetRoot) return;
    const controller = new AbortController();
    let stopWatch: (() => void) | undefined;
    let disposed = false;

    void channelClient
      .watchRoot(
        target.rootHandle,
        (event) => {
          if (disposed) return;
          invalidateFilesQueriesOnWatchEvent(queryClient, targetEnvironmentKey, event);
          if (event.agentWrites !== undefined) {
            model.setRootAgentWritesByHandle(event.root, event.agentWrites);
            const matched = event.agentWrites.find((item) => item.path === target.path);
            setFallbackAgentWrite({ key: targetKey, write: matched });
          }
          publishFilesWatchEvent(targetEnvironmentKey, event);
        },
        {
          signal: controller.signal,
          onReconnect: () => {
            refreshFilesAfterWatchReconnect(queryClient, targetEnvironmentKey, target.rootHandle);
          },
        },
      )
      .then((stop) => {
        if (disposed || controller.signal.aborted) {
          stop();
          return;
        }
        stopWatch = stop;
      })
      .catch(() => {
        // Non-fatal: Peek keeps displaying its loaded content if watch cannot start.
      });

    return () => {
      disposed = true;
      controller.abort();
      stopWatch?.();
      stopWatch = undefined;
    };
  }, [
    railWatchesTargetRoot,
    channelClient,
    queryClient,
    model,
    targetEnvironmentKey,
    target.rootHandle,
    target.path,
    targetKey,
  ]);

  const liveWrite = useLiveFileAgentWrite({
    model,
    environmentId: target.environmentId,
    rootHandle: target.rootHandle,
    path: target.path,
    readState,
    fallbackAgentWrite:
      !railWatchesTargetRoot && fallbackAgentWrite?.key === targetKey
        ? fallbackAgentWrite.write
        : undefined,
  });

  const { sheetRef, geometry, paneDropTarget, draggingResize, onResizeStart, onHeaderDragStart } =
    usePeekShell({
      sidebarCollapsed,
      railOpen,
      placement: {
        kind: "anchored",
        preferredWidth,
        minVisibleGridWidth: FILE_PEEK_MIN_REMAINING_GRID,
        minHeight: 120,
        outset: FILE_PEEK_OUTSET_PX,
      },
      keepOpenSelectors: [
        '[data-slot="files-rail"]',
        '[data-slot="files-resize-handle"]',
        '[data-slot="shell-right-anchor"]',
        '[data-slot="file-peek-menu"]',
        '[data-slot="files-row-menu"]',
      ],
      onDismiss: closeWithFocus,
      resize: {
        clampWidth: clampPeekWidth,
        onWidthChange: setPreferredWidth,
        onWidthCommit: writeStoredPeekWidth,
      },
      onDropAsPane:
        onOpenAsPane && readState.status !== "gone" && readState.meta?.kind !== "binary"
          ? ({ targetPaneId, direction }) => {
              onMarkPinTransition();
              onOpenAsPane(target, { targetPaneId, direction }, readState.meta?.kind);
            }
          : undefined,
    });

  useFilePeekKeyboard({
    target,
    model,
    sheetRef,
    selection,
    readState,
    desktopBridge,
    absolutePath,
    onSendSelection: handleSendSelection,
    onCloseWithFocus: closeWithFocus,
    onMarkPinTransition,
    onOpenAsPane,
    onSyncTreePath: syncPeekToTreePath,
  });

  function closeWithFocus(restoreTerminal: boolean): void {
    onCloseWithMode(
      restoreTerminal,
      lastSentTargetRef.current ?? targetReference ?? target.sourceTerminal ?? null,
    );
  }

  function syncPeekToTreePath(nextPath: string | null): void {
    if (!nextPath) return;
    const row = model
      .getSnapshot()
      .rows.find((item) => item.kind === "entry" && item.entry.path === nextPath);
    if (row && row.kind === "entry" && row.entry.kind !== "dir") {
      model.select(nextPath);
      onSelectPath(nextPath);
    }
  }

  return (
    <FilePeekOverlaySheet
      sheetRef={sheetRef}
      target={target}
      readState={readState}
      changeEntry={changeEntry}
      diffState={diffState}
      defaultView={defaultView}
      activeViewMode={activeViewMode}
      onViewModeChange={(mode) => setViewSelection({ key: viewKey, mode })}
      canOpenLocally={canOpenLocally}
      onOpenAsPane={
        onOpenAsPane
          ? () => {
              onMarkPinTransition();
              onOpenAsPane(target, undefined, readState.meta?.kind);
            }
          : undefined
      }
      targetTerminalName={targetTerminalName}
      canInsertPath={Boolean(targetTerminalHandle)}
      sendingSelection={sendingSelection}
      selection={selection}
      onSendSelection={handleSendSelection}
      onCopySelection={handleCopySelection}
      onClose={() => closeWithFocus(true)}
      onFocus={() => sheetRef.current?.focus({ preventScroll: true })}
      onHeaderDragStart={onHeaderDragStart}
      draggingHeader={paneDropTarget !== null}
      onOpenFileLink={(targetPath) => {
        const row = model
          .getSnapshot()
          .rows.find((item) => item.kind === "entry" && item.entry.path === targetPath);
        if (row && row.kind === "entry") {
          model.select(targetPath);
        }
        onSelectPath(targetPath);
      }}
      onMoreMenuOpenChange={(open) => {
        if (open) {
          menuControlSnapshotRef.current = targetTerminalHandle?.getControlSnapshot();
        }
      }}
      onInsertPath={handleInsertPath}
      onCopyPath={() =>
        void copyFileText(absolutePath ?? target.path, "Copied path", desktopBridge)
      }
      onCopyRelativePath={() =>
        void copyFileText(target.path, "Copied relative path", desktopBridge)
      }
      onOpenInEditor={canOpenLocally ? () => void handleOpenInEditor() : undefined}
      onRevealInFinder={canOpenLocally ? () => void handleRevealInFinder() : undefined}
      onDragResizeStart={onResizeStart}
      draggingResize={draggingResize}
      renderTextContent={renderTextContent}
      statusStrip={liveWrite.statusStrip}
      justWrittenRanges={
        liveWrite.justWrittenRanges.length > 0 ? liveWrite.justWrittenRanges : undefined
      }
      paneDropTarget={paneDropTarget}
      style={geometry}
    />
  );
}

import { extractSelectedLinesText, formatSelectionReference } from "@sigo/code-view";
import type { FilesTreeModel } from "@sigo/files/client";
import type { FilesAgentWrite, FilesFileKind } from "@sigo/files/contract";
import { useFilesTreeState } from "@sigo/files/headless";
import type { TerminalReference } from "@sigo/terminals/contract";
import { useQueryClient } from "@tanstack/react-query";
import { useEffect, useEffectEvent, useRef, useState } from "react";

import { toast } from "../../ui/index.ts";
import { desktopFileActionResultSchema } from "../desktop/desktop-workbench.ts";
import { useDesktopBridge } from "../desktop/use-desktop-bridge.ts";
import { computerClient, environmentKey } from "../environment/environment-api.ts";
import { useFocusedTerminal } from "../workbench/focused-terminal.ts";
import { PeekPaneDropPreview } from "../workbench/peek/peek-pane-drop-preview.tsx";
import { usePeekFocusRestore } from "../workbench/peek/use-peek-focus-restore.ts";
import { usePeekShell } from "../workbench/peek/use-peek-shell.ts";
import { consumeFocusKey } from "../workbench/shortcuts.ts";
import { getTerminalPaneTarget, highlightSendTarget } from "../workbench/terminal-pane-targets.ts";
import type { TerminalControlSnapshot } from "../workbench/terminal-session-types.ts";
import { useWorkbench } from "../workbench/workbench-context.ts";
import { useWorkbenchStores } from "../workbench/workbench-stores.tsx";
import { useLiveFileAgentWrite } from "./file-agent-write.ts";
import { useFileDiff } from "./file-diff-query.ts";
import { joinAbsoluteFilePath, type OpenFilePaneOptions } from "./file-pane-requests.ts";
import {
  clampPeekWidth,
  FILE_PEEK_MIN_REMAINING_GRID,
  FILE_PEEK_OUTSET_PX,
  readStoredPeekWidth,
  writeStoredPeekWidth,
  type FilePeekTarget,
} from "./file-peek-state.ts";
import {
  FilePeekSheet,
  type FilePeekTextViewerProps,
  type FilePeekViewMode,
} from "./file-peek-view.tsx";
import { useFileRead } from "./file-read-query.ts";
import { useCodeLineSelection } from "./file-selection-toolbar.tsx";
import { copyFileText } from "./file-view-shared.tsx";
import { getFilesChannelClient } from "./files-channel-registry.ts";
import { joinRootAndRelativePath, sendTextToTerminalTarget } from "./files-send-to-terminal.ts";
import {
  refreshFilesAfterWatchReconnect,
  invalidateFilesQueriesOnWatchEvent,
  publishFilesWatchEvent,
} from "./files-watch.ts";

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
  const [sendingSelection, setSendingSelection] = useState(false);
  const [fallbackAgentWrite, setFallbackAgentWrite] = useState<{
    readonly key: string;
    readonly write: FilesAgentWrite | undefined;
  } | null>(null);
  const selectionControlSnapshotRef = useRef<TerminalControlSnapshot | undefined>(undefined);
  const menuControlSnapshotRef = useRef<TerminalControlSnapshot | undefined>(undefined);
  const lastSentTargetRef = useRef<TerminalReference | null>(null);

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

  const selection = useCodeLineSelection({
    path: target.path,
    lineCount,
    onSelectionStarted: () => {
      selectionControlSnapshotRef.current = targetTerminalHandle?.getControlSnapshot();
    },
  });

  const viewKey = `${target.rootHandle}\0${target.path}\0${target.defaultView ?? "file"}`;
  const [viewSelection, setViewSelection] = useState<{
    readonly key: string;
    readonly mode: FilePeekViewMode;
  } | null>(null);
  const isDeletedUnreadable = changeEntry?.status === "deleted" && readState.status === "error";
  const defaultView: FilePeekViewMode =
    target.defaultView === "diff" || isDeletedUnreadable ? "diff" : "file";
  const activeViewMode: FilePeekViewMode =
    viewSelection?.key === viewKey ? viewSelection.mode : defaultView;

  const shouldFetchDiff =
    activeViewMode === "diff" &&
    !changeEntry?.binary &&
    readState.meta?.kind !== "binary" &&
    readState.meta?.kind !== "image" &&
    !readState.meta?.truncated;

  const diffState = useFileDiff({
    enabled: shouldFetchDiff,
    client: channelClient,
    environmentKey: targetEnvironmentKey,
    rootHandle: target.rootHandle,
    path: target.path,
    revision: target.revision,
    priority: "peek",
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

  async function sendText(
    rawText: string,
    expectedControl: TerminalControlSnapshot | undefined,
    updateSnapshot: (next: TerminalControlSnapshot | undefined) => void,
  ): Promise<void> {
    const handle = getTerminalPaneTarget(stores, targetReference);
    if (!handle || !targetReference) {
      toast.error("No active terminal to insert into.");
      return;
    }
    setSendingSelection(true);
    try {
      const outcome = await sendTextToTerminalTarget(handle, rawText, {
        ...(expectedControl && { expectedControl }),
      });
      if (outcome.status === "sent") {
        lastSentTargetRef.current = targetReference;
        onRememberFocusTarget(targetReference);
        updateSnapshot(handle.getControlSnapshot());
        return;
      }
      if (outcome.status === "aborted" && outcome.reason === "taken_over") {
        // Update snapshot so a subsequent deliberate click can implicitly take control.
        updateSnapshot(handle.getControlSnapshot());
        const who = outcome.holderName ?? "Another device";
        toast.error(`${who} just took control of ${handle.title}. Nothing was sent.`);
        return;
      }
      if (outcome.status === "unknown") {
        toast.error("Insert outcome unknown. Check the terminal before retrying.");
        return;
      }
      toast.error(`Could not insert into ${handle.title}.`);
    } finally {
      setSendingSelection(false);
    }
  }

  function handleSendSelection(): void {
    if (!selection.range || sendingSelection) return;
    const referenceText = formatSelectionReference(target.path, selection.range);
    void sendText(referenceText, selectionControlSnapshotRef.current, (next) => {
      selectionControlSnapshotRef.current = next;
    });
  }

  function handleCopySelection(): void {
    if (!selection.range) return;
    const lines =
      readState.status === "ready" || readState.status === "gone"
        ? (readState.document.lines ?? [])
        : [];
    const text = extractSelectedLinesText(lines, selection.range);
    void copyFileText(text, "Copied selection", desktopBridge);
  }

  function handleInsertPath(): void {
    void sendText(target.path, menuControlSnapshotRef.current, (next) => {
      menuControlSnapshotRef.current = next;
    });
  }

  async function handleOpenInEditor(): Promise<void> {
    if (!desktopBridge?.files || !absolutePath) return;
    const raw = await desktopBridge.files.openPath(absolutePath);
    const parsed = desktopFileActionResultSchema.safeParse(raw);
    if (!parsed.success || !parsed.data.ok) {
      toast.error("Could not open file in editor.");
    }
  }

  async function handleRevealInFinder(): Promise<void> {
    if (!desktopBridge?.files || !absolutePath) return;
    const raw = await desktopBridge.files.revealInFolder(absolutePath);
    const parsed = desktopFileActionResultSchema.safeParse(raw);
    if (!parsed.success || !parsed.data.ok) {
      toast.error("Could not reveal file in Finder.");
    }
  }

  // Capture-phase keyboard handler: Esc always closes Peek (never reaching any terminal),
  // Cmd/Ctrl+Enter sends active line selection, Space closes Peek when focused inside Peek,
  // and arrow keys continue browsing the Files tree.
  const handleWindowKeyDown = useEffectEvent((event: KeyboardEvent): void => {
    if (event.isComposing || event.keyCode === 229) return;

    const active = document.activeElement instanceof HTMLElement ? document.activeElement : null;
    // Scratch overlays File Peek; keys typed inside Scratch (including Esc and Cmd+Enter) belong to Scratch.
    if (active?.closest("[data-scratch-sheet]")) return;
    const inMenu = Boolean(active?.closest('[role="menu"], [data-slot="file-peek-menu"]'));
    const inPeek = Boolean(active && sheetRef.current?.contains(active));

    if (
      (event.metaKey || event.ctrlKey) &&
      !event.altKey &&
      !event.shiftKey &&
      event.key === "Enter" &&
      selection.range &&
      !inMenu
    ) {
      event.preventDefault();
      event.stopImmediatePropagation();
      handleSendSelection();
      return;
    }

    if (
      event.altKey &&
      (event.metaKey || event.ctrlKey) &&
      !event.shiftKey &&
      event.key.toLowerCase() === "c" &&
      inPeek &&
      !inMenu
    ) {
      event.preventDefault();
      event.stopImmediatePropagation();
      void copyFileText(absolutePath ?? target.path, "Copied path", desktopBridge);
      return;
    }

    if (event.metaKey || event.ctrlKey || event.altKey) return;

    if (event.key === "Escape") {
      // Consume Esc in capture phase so it NEVER leaks to any terminal.
      if (inMenu) return;
      consumeFocusKey(event);
      event.stopImmediatePropagation();
      closeWithFocus(true);
      return;
    }

    if (!inPeek || inMenu) return;

    if (event.key === " ") {
      if (active?.closest("button, a, input, textarea, [role='menuitem']")) return;
      consumeFocusKey(event);
      event.stopImmediatePropagation();
      closeWithFocus(true);
      return;
    }

    if (event.key === "Enter") {
      if (active?.closest("button, a, input, textarea, [role='tab'], [role='menuitem']")) return;
      consumeFocusKey(event);
      event.stopImmediatePropagation();
      const canPin = readState.status !== "gone" && readState.meta?.kind !== "binary";
      if (canPin && onOpenAsPane) {
        onMarkPinTransition();
        onOpenAsPane(target, undefined, readState.meta?.kind);
      }
      return;
    }

    switch (event.key) {
      case "ArrowDown":
        event.preventDefault();
        event.stopImmediatePropagation();
        syncPeekToTreePath(model.moveFocus("next"));
        return;
      case "ArrowUp":
        event.preventDefault();
        event.stopImmediatePropagation();
        syncPeekToTreePath(model.moveFocus("prev"));
        return;
      case "Home":
        event.preventDefault();
        event.stopImmediatePropagation();
        syncPeekToTreePath(model.moveFocus("first"));
        return;
      case "End":
        event.preventDefault();
        event.stopImmediatePropagation();
        syncPeekToTreePath(model.moveFocus("last"));
        return;
      case "ArrowRight": {
        event.preventDefault();
        event.stopImmediatePropagation();
        const out = model.handleRightArrow();
        if (out.action === "focus-child") syncPeekToTreePath(out.path);
        return;
      }
      case "ArrowLeft": {
        event.preventDefault();
        event.stopImmediatePropagation();
        const out = model.handleLeftArrow();
        if (out.action === "focus-parent") syncPeekToTreePath(out.path);
        return;
      }
      default:
        return;
    }
  });

  useEffect(() => {
    window.addEventListener("keydown", handleWindowKeyDown, true);
    return () => window.removeEventListener("keydown", handleWindowKeyDown, true);
  }, []);

  const fullPath = target.rootPath
    ? joinAbsoluteFilePath(target.rootPath, target.path)
    : target.path;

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
        onViewModeChange={(mode) => setViewSelection({ key: viewKey, mode })}
        targetLine={target.targetLine}
        computerName={target.computerName}
        isRemoteComputer={target.isRemoteComputer}
        canOpenLocally={canOpenLocally}
        canOpenAsPane={Boolean(onOpenAsPane)}
        targetTerminalName={targetTerminalName}
        canInsertPath={Boolean(targetTerminalHandle)}
        sendingSelection={sendingSelection}
        selectedRange={selection.range}
        onLinePointerDown={selection.onLinePointerDown}
        onLinePointerEnter={selection.onLinePointerEnter}
        onSendSelection={handleSendSelection}
        onCopySelection={handleCopySelection}
        onClose={() => closeWithFocus(true)}
        onPeek={() => sheetRef.current?.focus({ preventScroll: true })}
        onOpenAsPane={
          onOpenAsPane
            ? () => {
                onMarkPinTransition();
                onOpenAsPane(target, undefined, readState.meta?.kind);
              }
            : undefined
        }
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
        onCopyPath={() => void copyFileText(absolutePath ?? fullPath, "Copied path", desktopBridge)}
        onCopyRelativePath={() =>
          void copyFileText(target.path, "Copied relative path", desktopBridge)
        }
        onOpenInEditor={canOpenLocally ? () => void handleOpenInEditor() : undefined}
        onRevealInFinder={canOpenLocally ? () => void handleRevealInFinder() : undefined}
        onDragResizeStart={onResizeStart}
        draggingResize={draggingResize}
        renderTextContent={renderTextContent}
        statusStrip={liveWrite.statusStrip ?? fromTerminalStrip}
        justWrittenRanges={
          liveWrite.justWrittenRanges.length > 0 ? liveWrite.justWrittenRanges : undefined
        }
        style={geometry}
      />
    </>
  );
}

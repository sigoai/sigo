import { type Accessor, cleanup, computed, type Point, signal, View } from "nsh";
import {
  type ChatViewModesSnapshot,
  type LayoutShellSnapshot,
  type PaneChromeSliceVm,
  type PaneSummarySnapshot,
  type ShellSnapshot,
  SigoChat,
  SigoInbox,
  SigoLayout,
  SigoProjection,
  SigoShell,
} from "sigo-native";

import { type PaneViewMode, parseViewModeMap } from "../../chat/index.ts";
import { registerComponentCommand } from "../../shortcuts/index.ts";
import type { PaneSurfaceHandle } from "../../terminal/index.ts";
import { confirmAlert, popupMenu } from "../../ui/index.ts";
import { activePaneDrag, type PaneDragPayload, PaneDragSourceDim } from "../drag/index.ts";
import {
  buildPaneMenuItems,
  type ChatDetailMode,
  fallbackPaneSliceFromLegacy,
  formatCopyTerminalId,
  formatPaneSubtitle,
  type PaneTransferNotice,
  resolvePaneFocusSurface,
  shouldShowAttentionRing,
} from "./pane-chrome-model.ts";
import { usePaneResize } from "./pane-resize.ts";
import { PaneChromeBody } from "./PaneChromeBody.tsx";
import { PaneChromeHeader, type PaneGripPreview } from "./PaneChromeHeader.tsx";
import {
  PaneBottomBar,
  PaneObservingBar,
  PaneOtherInputBar,
  PaneUploadBar,
} from "./PaneInPaneBars.tsx";

export interface PaneChromeProps {
  readonly paneId: string;
  readonly layout: Accessor<LayoutShellSnapshot>;
  readonly snapshot?: Accessor<ShellSnapshot>;
  readonly stageHidden?: Accessor<boolean>;
  /** Optional per-pane slice override (for isolated fixtures/tests). Defaults to `SigoProjection.paneChrome(paneId)`. */
  readonly paneSlice?: Accessor<PaneChromeSliceVm>;
  /** Optional total `Needs you` count across Inbox for the `Waiting for reply` remaining badge. */
  readonly needsYouCount?: Accessor<number>;
  /** Optional offline override for the pane's hosting computer. */
  readonly offline?: Accessor<boolean>;
  /** Optional active file upload / transfer notice for this pane. */
  readonly transfer?: Accessor<PaneTransferNotice | null>;
  /** Optional Reduce Motion override (defaults to shell snapshot's `reducedMotion`). */
  readonly reducedMotion?: Accessor<boolean>;
  /** Optional test hook to skip opening the modal native OS popup while still recording probe state. */
  readonly skipNativeMenuPopup?: boolean;
  /** Optional override forcing the 55% source dim wash visible (for design fixtures). */
  readonly dragSourceOverride?: Accessor<boolean>;
  /** Optional override forcing the drag grip into a board state (for design fixtures). */
  readonly gripOverride?: Accessor<PaneGripPreview | undefined>;
}

function dispatchLayout(intent: Record<string, unknown>): void {
  void SigoLayout.dispatch(JSON.stringify(intent)).catch(() => {
    // Non-fatal in standalone fixtures without a connected core.
  });
}

function dispatchShell(intent: Record<string, unknown>): void {
  void SigoShell.dispatch(JSON.stringify(intent)).catch(() => {
    // Non-fatal in standalone fixtures without a connected core.
  });
}

function handleNextNeedsYou(): void {
  void SigoInbox.nextNeedsYou().catch(() => {
    // Non-fatal in standalone fixtures.
  });
}

/**
 * Native TSX pane chrome (`PaneCard.dc.html`, `DeskPaneName.dc.html`, Decisions 0115 / 0138 /
 * 0156 / 0157, `DU-008`, `SIGO-1118`) wrapping the Sigo-owned `sigo.pane` Metal view and
 * same-pane `ChatPane`.
 *
 * Reads per-pane `SigoProjection.paneChrome(paneId)` slice signals so single-pane focus and
 * status transitions re-render only the affected pane without touching sibling panes or
 * remounting `CAMetalLayer`.
 */
export function PaneChrome(props: PaneChromeProps) {
  const surfaceRef = signal<PaneSurfaceHandle | undefined>(undefined);
  const renaming = signal(false);
  const renameDraft = signal("");
  const chatDetailMode = signal<ChatDetailMode>("normal");
  const projectedSliceAccessor = signal<Accessor<PaneChromeSliceVm> | undefined>(undefined);
  const viewModesAccessor = signal<Accessor<ChatViewModesSnapshot> | undefined>(undefined);

  if (!props.paneSlice) {
    void SigoProjection.paneChrome(props.paneId)
      .then((sig) => {
        projectedSliceAccessor.set(sig);
      })
      .catch(() => {
        // Standalone fixtures may not boot the projection runtime; fall back to layout snapshot.
      });
  }

  void SigoChat.viewModes()
    .then((sig) => {
      viewModesAccessor.set(sig);
    })
    .catch(() => {
      // Standalone fixtures may not boot SigoChat; default to terminal mode.
    });

  // Per-pane slice accessor: once `paneSlice` (injected) or `SigoProjection.paneChrome(paneId)`
  // is active, this computed does NOT subscribe to `props.layout()` so sibling pane updates do
  // zero reactive work here.
  const slice = computed<PaneChromeSliceVm>(() => {
    if (props.paneSlice) {
      return props.paneSlice();
    }
    const projected = projectedSliceAccessor()?.();
    if (projected && projected.paneId === props.paneId) {
      return projected;
    }
    const layoutPane = props.layout().panes.find((entry) => entry.paneId === props.paneId);
    const livePane = props.snapshot?.().panes.find((entry) => entry.paneId === props.paneId);
    return fallbackPaneSliceFromLegacy(props.paneId, layoutPane, livePane);
  });

  const livePane = computed<PaneSummarySnapshot | undefined>(() =>
    props.snapshot?.().panes.find((entry) => entry.paneId === props.paneId),
  );

  const theme = computed(() => props.layout().theme || "dark");
  const terminalId = computed(() => slice().terminalId);
  const fontSizePx = computed(
    () => livePane()?.fontSizePx ?? props.snapshot?.().terminalFontSizePx ?? 13,
  );
  const reducedMotion = computed(
    () => props.reducedMotion?.() ?? props.snapshot?.().reducedMotion ?? false,
  );
  const offline = computed(() => props.offline?.() ?? false);
  const needsYouCount = computed(() => props.needsYouCount?.() ?? 0);
  const transfer = computed(() => props.transfer?.() ?? null);

  const chatAvailable = computed(() => slice().chatAvailable);
  const viewMode = computed<PaneViewMode>(() => {
    if (!chatAvailable()) return "terminal";
    const modes = viewModesAccessor()?.();
    if (modes) {
      const byPane = parseViewModeMap(modes.paneModesJson)[props.paneId];
      if (byPane) return byPane;
      const tid = terminalId();
      if (tid.length > 0) {
        const byTerm = parseViewModeMap(modes.terminalPrefsJson)[tid];
        if (byTerm) return byTerm;
      }
    }
    return "terminal";
  });

  const hiddenByStage = computed(() => Boolean(props.stageHidden?.()));
  const paneVisible = computed(() => !hiddenByStage() && slice().visible);
  const filePath = computed(() => slice().filePath ?? "");
  const environmentId = computed(() => slice().environmentId);
  const coreId = computed(() => slice().coreId);
  const isFilePane = computed(() => filePath().length > 0);
  const showTerminal = computed(() => paneVisible() && !isFilePane() && viewMode() === "terminal");
  const showChat = computed(() => paneVisible() && !isFilePane() && viewMode() === "chat");

  const focused = computed(() => slice().focused);
  const solo = computed(() => slice().solo);
  const zoomed = computed(() => slice().zoomed);
  const exited = computed(() => slice().exited);
  const exitCode = computed<number | null>(() => slice().exitCode ?? null);
  const agentState = computed<string | null>(() => slice().agentState ?? null);
  const attentionMessage = computed<string | null>(() => slice().attentionMessage ?? null);
  const observing = computed(() => slice().controlState === "Observing");
  const connectionIssue = computed(() => {
    if (offline()) return "Computer offline";
    const pane = livePane();
    if (
      !exited() &&
      showTerminal() &&
      pane?.terminalId === terminalId() &&
      pane.controlState === "Unmounted"
    )
      return "Terminal disconnected";
    return "";
  });
  const keyboardStatus = computed(() => {
    if (!props.snapshot || !showTerminal() || connectionIssue() || exited()) return "";
    const pane = livePane();
    if (!pane || pane.terminalId !== terminalId() || pane.controlState === "Mounting") {
      return "Waiting for terminal...";
    }
    if (pane.inputGated) return "Waiting for terminal input...";
    if (pane.keyboardAccess === "output") return "Reviewing output. Press Enter to resume input.";
    if (pane.controlState === "Taking") return "Taking control...";
    return "";
  });
  const otherHolder = computed(() => slice().otherHolder);
  const fitLocked = computed(() => slice().fitLocked);
  const isAgent = computed(() => slice().isAgent);
  const agentKey = computed<string | null>(() => slice().programKey ?? slice().programName ?? null);
  const title = computed(() => {
    const current = slice();
    if (current.title.length > 0) return current.title;
    if (current.filePath && current.filePath.length > 0) {
      const segments = current.filePath.split("/");
      return segments[segments.length - 1] || current.filePath;
    }
    return current.terminalId || props.paneId;
  });
  const subtitle = computed(() => formatPaneSubtitle(slice()));

  const focusSurface = computed(() => resolvePaneFocusSurface(focused(), solo()));
  const attentionRing = computed(() => shouldShowAttentionRing(focused(), agentState()));

  const cardClass = computed(() => {
    const ring = attentionRing() ? "border-status-attention-ring" : "";
    return `relative flex-1 flex-col overflow-hidden rounded-(--radius-panel) corner-squircle bg-${focusSurface()} ${ring}`.trim();
  });

  const isDragSource = computed(
    () => Boolean(props.dragSourceOverride?.()) || activePaneDrag()?.paneId === props.paneId,
  );

  const paneDragPayload = computed<PaneDragPayload | undefined>(() => {
    if (solo() || zoomed() || offline()) return undefined;
    const layoutSnap = props.layout();
    return {
      kind: "sigo-pane",
      spaceId: layoutSnap.activeSpaceId,
      tabId: layoutSnap.activeTabId,
      paneId: props.paneId,
      terminalId: terminalId(),
      title: title(),
      agentKey: agentKey(),
      isAgent: isAgent(),
      layoutVersion: layoutSnap.version,
    };
  });

  const focusTerminalSurface = () => {
    if (viewMode() === "terminal") {
      surfaceRef()?.command("focus", {});
    }
  };

  const focusThisPane = () => {
    focusTerminalSurface();
    dispatchLayout({ type: "focusPane", paneId: props.paneId });
  };

  const setViewMode = (mode: PaneViewMode) => {
    if (mode === "chat" && !chatAvailable()) return;
    void SigoChat.setViewMode(props.paneId, terminalId(), mode).catch(() => {
      // Non-fatal in standalone fixtures.
    });
    if (mode === "terminal") {
      surfaceRef()?.command("focus", {});
    }
  };

  const resize = usePaneResize(props.paneId, props.layout, focusTerminalSurface);

  const startRename = () => {
    renameDraft.set(title());
    renaming.set(true);
  };

  cleanup(
    registerComponentCommand("rename-pane", () => {
      if (!focused()) return false;
      startRename();
      return true;
    }),
  );

  const commitRename = () => {
    if (!renaming()) return;
    const next = renameDraft().trim();
    renaming.set(false);
    if (next.length > 0 && next !== title()) {
      dispatchLayout({ type: "renamePane", paneId: props.paneId, name: next });
    }
  };

  const cancelRename = () => {
    renaming.set(false);
    renameDraft.set(title());
  };

  const handleEndTerminal = () => {
    void confirmAlert({
      title: "End terminal?",
      description: `This will terminate "${title()}" and stop its running process.`,
      confirmLabel: "End terminal",
      cancelLabel: "Cancel",
      destructive: true,
    }).then((confirmed) => {
      if (!confirmed) return;
      dispatchLayout({
        type: "closePane",
        paneId: props.paneId,
        disposition: "end",
      });
    });
  };

  const openPaneMenu = (at?: Point) => {
    const current = slice();
    const copyableTerminalId = formatCopyTerminalId(
      current.terminalId,
      current.isRemoteMachine,
      current.machineName,
    );
    const items = buildPaneMenuItems({
      paneId: props.paneId,
      terminalId: current.terminalId,
      copyableTerminalId,
      chatAvailable: current.chatAvailable,
      viewMode: viewMode(),
      chatDetailMode: chatDetailMode(),
      zoomed: current.zoomed,
      solo: current.solo,
      fontSizePx: fontSizePx(),
      onSetViewMode: setViewMode,
      onSetChatDetailMode: (mode) => chatDetailMode.set(mode),
      onSplitRight: () =>
        dispatchLayout({ type: "createSplit", paneId: props.paneId, direction: "right" }),
      onSplitDown: () =>
        dispatchLayout({ type: "createSplit", paneId: props.paneId, direction: "down" }),
      onToggleZoom: () => dispatchLayout({ type: "toggleZoomPane" }),
      onResize: resize.begin,
      onStepFontSize: (direction) => dispatchShell({ type: "stepTerminalFontSize", direction }),
      onStartRename: startRename,
      onCopyTerminalId: () => dispatchLayout({ type: "copyTerminalId" }),
      onInsertFile: () => dispatchLayout({ type: "insertFile", paneId: props.paneId }),
      onClosePane: () =>
        dispatchLayout({ type: "closePane", paneId: props.paneId, disposition: "keep" }),
      onEndTerminal: handleEndTerminal,
    });
    void popupMenu(items, {
      menuId: `pane-menu-${props.paneId}`,
      ...(at !== undefined && { at }),
      ...(props.skipNativeMenuPopup === true && { skipNativePopup: true }),
    });
  };

  const handleTakeControl = () => {
    focusTerminalSurface();
    dispatchShell({ type: "takeControl", paneId: props.paneId });
  };

  const handleRerun = () => {
    dispatchLayout({ type: "rerunPane", paneId: props.paneId });
  };

  const handleClosePane = () => {
    dispatchLayout({ type: "closePane", paneId: props.paneId, disposition: "keep" });
  };

  return (
    <View
      testID={`pane-card-${props.paneId}`}
      role="region"
      accessibilityLabel={`Pane ${title()}`}
      class={cardClass()}
      style={{
        borderWidth: attentionRing() ? 1.5 : 0,
        visibility: paneVisible() ? "visible" : "hidden",
        pointerEvents: paneVisible() ? "auto" : "none",
      }}
    >
      <PaneChromeHeader
        paneId={props.paneId}
        title={title}
        subtitle={subtitle}
        agentKey={agentKey}
        isAgent={isAgent}
        agentState={agentState}
        exited={exited}
        offline={offline}
        reducedMotion={reducedMotion}
        chatAvailable={chatAvailable}
        viewMode={viewMode}
        theme={theme}
        solo={solo}
        zoomed={zoomed}
        surface={focusSurface}
        renaming={renaming}
        resizing={resize.active}
        resizeTight={resize.tight}
        renameDraft={renameDraft}
        dragPayload={paneDragPayload}
        {...(props.gripOverride ? { gripOverride: props.gripOverride } : {})}
        onRenameDraftChange={(value) => renameDraft.set(value)}
        onStartRename={startRename}
        onCommitRename={commitRename}
        onCancelRename={cancelRename}
        onFocus={focusThisPane}
        onSetViewMode={setViewMode}
        onOpenMenu={openPaneMenu}
        onCancelResize={resize.cancel}
        onSaveResize={resize.save}
      />

      <PaneUploadBar paneId={props.paneId} transfer={transfer} />
      <PaneObservingBar
        paneId={props.paneId}
        observing={() => observing() && keyboardStatus() === ""}
        otherHolder={otherHolder}
        fitLocked={fitLocked}
        onTakeControl={handleTakeControl}
      />
      <PaneOtherInputBar paneId={props.paneId} otherHolder={otherHolder} observing={observing} />

      <PaneChromeBody
        paneId={props.paneId}
        surface={focusSurface}
        isFilePane={isFilePane}
        filePath={filePath}
        environmentId={environmentId}
        coreId={coreId}
        showTerminal={showTerminal}
        showChat={showChat}
        focused={focused}
        livePane={livePane}
        terminalId={terminalId}
        theme={theme}
        fontSizePx={fontSizePx}
        onSurfaceRef={(node) => surfaceRef.set(node)}
        onFocusTerminal={focusTerminalSurface}
        onSwitchToTerminal={() => setViewMode("terminal")}
        keyboardStatus={keyboardStatus}
      />

      <PaneBottomBar
        paneId={props.paneId}
        connectionIssue={connectionIssue}
        exited={exited}
        exitCode={exitCode}
        agentState={agentState}
        attentionMessage={attentionMessage}
        needsYouCount={needsYouCount}
        onRetryOffline={() => dispatchLayout({ type: "syncLayout", retryPaneId: props.paneId })}
        onRerun={handleRerun}
        onClosePane={handleClosePane}
        onNextNeedsYou={handleNextNeedsYou}
      />

      <PaneDragSourceDim paneId={props.paneId} active={isDragSource} />
    </View>
  );
}

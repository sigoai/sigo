import { type Accessor, cleanup, computed, effect, type Point, signal, untracked, View } from "nsh";
import {
  type ChatViewModesSnapshot,
  type LayoutShellSnapshot,
  type PaneChromeSliceVm,
  type PaneSummarySnapshot,
  type ShellSnapshot,
  SigoChat,
  SigoLayout,
  SigoProjection,
  SigoShell,
} from "sigo-native";

import { type ChatDetailMode, type PaneViewMode, parseViewModeMap } from "../../chat/index.ts";
import { handleTargetedCommand, registerComponentCommand } from "../../shortcuts/index.ts";
import type { PaneSurfaceHandle } from "../../terminal/index.ts";
import { CARD_CLASS, confirmAlert, popupMenu } from "../../ui/index.ts";
import { copyTerminalId } from "../copy-terminal-id.ts";
import { activePaneDrag, type PaneDragPayload, PaneDragSourceDim } from "../drag/index.ts";
import { openWorktreePicker } from "../worktree/open-worktree-picker.ts";
import {
  fallbackPaneSliceFromLegacy,
  formatCopyTerminalId,
  type PaneTransferNotice,
  resolvePaneFocusSurface,
} from "./pane-chrome-model.ts";
import { usePaneResize } from "./pane-resize.ts";
import { NO_PANE_SPACE } from "./pane-space.ts";
import { buildPaneTitleMenu } from "./pane-title-menu.ts";
import { PaneChromeBody } from "./PaneChromeBody.tsx";
import { PaneBottomBar, PaneObservingBar, PaneUploadBar } from "./PaneInPaneBars.tsx";
import { type PaneSurroundings, PaneTitleRow, ResizeActions } from "./PaneTitleRow.tsx";

/**
 * How long a pane observes before it says so. One that opens observes until it is measured, then takes
 * control (ADR-0095); a message for that moment would push the terminal down and resize its program twice.
 */
const OBSERVING_SETTLE_MS = 300;

/** A pane drawn outside the stage, as fixtures do. */
const ALONE: PaneSurroundings = {
  space: () => NO_PANE_SPACE,
  leadInset: () => 0,
  split: () => false,
  tucked: () => [],
  files: null,
};

export interface PaneChromeProps {
  readonly paneId: string;
  readonly layout: Accessor<LayoutShellSnapshot>;
  readonly snapshot?: Accessor<ShellSnapshot>;
  readonly stageHidden?: Accessor<boolean>;
  /** Optional per-pane slice override (for isolated fixtures/tests). Defaults to `SigoProjection.paneChrome(paneId)`. */
  readonly paneSlice?: Accessor<PaneChromeSliceVm>;
  /** Space, neighbors and Files of this pane; the stage passes them. */
  readonly around?: PaneSurroundings;
  /** Optional offline override for the pane's hosting computer. */
  readonly offline?: Accessor<boolean>;
  /** Optional active file upload / transfer notice for this pane. */
  readonly transfer?: Accessor<PaneTransferNotice | null>;
  /** Optional test hook to skip opening the modal native OS popup while still recording probe state. */
  readonly skipNativeMenuPopup?: boolean;
  /** Optional override forcing the 55% source dim wash visible (for design fixtures). */
  readonly dragSourceOverride?: Accessor<boolean>;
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

/**
 * One pane as a card (`PaneCard.dc.html`, `DeskPaneName.dc.html`, decisions 0138, 0156 and 0168,
 * `DU-008`, `SIGO-1118`) around the Sigo-owned `sigo.pane` Metal view and same-pane `ChatPane`.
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
  const offline = computed(() => props.offline?.() ?? false);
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
  const observing = computed(() => slice().controlState === "Observing");
  const observingSettled = signal(false);
  effect(() => {
    if (!observing()) return;
    const timer = setTimeout(() => observingSettled.set(true), OBSERVING_SETTLE_MS);
    return () => {
      clearTimeout(timer);
      observingSettled.set(false);
    };
  });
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
  const around = props.around ?? ALONE;

  const focusSurface = computed(() => resolvePaneFocusSurface(focused(), solo()));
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

  const resize = usePaneResize(props.paneId, props.layout, around.leadInset, focusTerminalSurface);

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

  handleTargetedCommand("rename-pane", (paneId) => {
    if (paneId !== props.paneId || !focused()) return false;
    untracked(startRename);
    return true;
  });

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
    const items = buildPaneTitleMenu(
      {
        space: around.space(),
        terminalId: current.terminalId,
        copyableTerminalId,
        fontSizePx: fontSizePx(),
        chatView: current.chatAvailable ? chatDetailMode() : null,
        split: current.solo ? "none" : current.zoomed ? "hidden" : "shown",
        changes: around.files?.changes() ?? null,
      },
      {
        goToTerminal: (id) => dispatchLayout({ type: "focusTerminal", terminalId: id }),
        rename: startRename,
        split: (direction) =>
          dispatchLayout({ type: "createSplit", paneId: props.paneId, direction }),
        openWorktree: (spaceId) => dispatchLayout({ type: "selectSpace", spaceId }),
        pickWorktree: openWorktreePicker,
        showChanges: () => around.files?.showChanges(),
        insertFile: () => dispatchLayout({ type: "insertFile", paneId: props.paneId }),
        copyTerminalId: () => copyTerminalId(copyableTerminalId),
        setChatView: (view) => chatDetailMode.set(view),
        resize: resize.begin,
        stepFontSize: (direction) => dispatchShell({ type: "stepTerminalFontSize", direction }),
        close: handleClosePane,
        end: handleEndTerminal,
      },
    );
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
      class={`relative flex-1 flex-col ${CARD_CLASS} bg-${focusSurface()}`}
      style={{
        visibility: paneVisible() ? "visible" : "hidden",
        pointerEvents: paneVisible() ? "auto" : "none",
      }}
    >
      <PaneTitleRow
        paneId={props.paneId}
        pane={slice}
        title={title}
        offline={offline}
        around={around}
        viewMode={viewMode}
        renaming={renaming}
        resizing={resize.active}
        resizeFit={resize.fit}
        renameDraft={renameDraft}
        dragPayload={paneDragPayload}
        onRenameDraftChange={(value) => renameDraft.set(value)}
        onCommitRename={commitRename}
        onCancelRename={cancelRename}
        onFocus={focusThisPane}
        onSetViewMode={setViewMode}
        onOpenMenu={openPaneMenu}
        onCancelResize={resize.cancel}
        onSaveResize={resize.save}
        onOnlyThisOne={() => dispatchLayout({ type: "toggleZoomPane" })}
        onShowBeside={(paneId) => dispatchLayout({ type: "focusPane", paneId })}
      />

      <PaneUploadBar paneId={props.paneId} transfer={transfer} />
      <PaneObservingBar
        paneId={props.paneId}
        observing={() => observing() && observingSettled() && keyboardStatus() === ""}
        otherHolder={otherHolder}
        fitLocked={fitLocked}
        onTakeControl={handleTakeControl}
      />
      <PaneChromeBody
        paneId={props.paneId}
        surface={focusSurface}
        isFilePane={isFilePane}
        filePath={filePath}
        environmentId={environmentId}
        coreId={coreId}
        showTerminal={showTerminal}
        showChat={showChat}
        chatDetailMode={chatDetailMode}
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
        onRetryOffline={() => dispatchLayout({ type: "syncLayout", retryPaneId: props.paneId })}
        onRerun={handleRerun}
        onClosePane={handleClosePane}
      />

      {() =>
        resize.active() && resize.fit() === "below" ? (
          // `sigo-native` lets clicks through here as it does in the title row.
          <View
            class="absolute top-[46px] right-2 z-20 flex-row items-center gap-1 rounded-(--radius-capsule) bg-surface-popover"
            desktop={{ windowDrag: false }}
          >
            <ResizeActions
              paneId={props.paneId}
              words={() => false}
              onCancel={resize.cancel}
              onSave={resize.save}
            />
          </View>
        ) : null
      }

      <PaneDragSourceDim paneId={props.paneId} active={isDragSource} />
    </View>
  );
}

import { type Accessor, cleanup, computed, effect, type Point, signal, untracked, View } from "nsh";
import type { ShellCommand } from "sigo-native";
import type { LayoutCommand } from "sigo-native";
import {
  type LayoutShellSnapshot,
  type PaneChromeSliceVm,
  type PaneSummarySnapshot,
  type SidebarInboxSliceVm,
  SigoChat,
  SigoLayout,
  SigoProjection,
  SigoShell,
} from "sigo-native";

import { watchInbox } from "../../inbox/watch-inbox.ts";
import { entryOf, loanRow, nativeLendActions } from "../../lending/index.ts";
import type { ShellSignals } from "../../shell/shell-signals.ts";
import { handleTargetedCommand, registerComponentCommand } from "../../shortcuts/index.ts";
import type { PaneSurfaceHandle } from "../../terminal/index.ts";
import { CARD_CLASS, keepNoticesAboveField, popupMenu, toast } from "../../ui/index.ts";
import { copyTerminalId } from "../copy-terminal-id.ts";
import { activePaneDrag, type PaneDragPayload, PaneDragSourceDim } from "../drag/index.ts";
import { openWorktreePicker } from "../worktree/open-worktree-picker.ts";
import {
  fallbackPaneSliceFromLegacy,
  formatCopyTerminalId,
  offlineLook,
  paneKeyboardStatus,
  type PaneTransferNotice,
  resolvePaneFocusSurface,
} from "./pane-chrome-model.ts";
import { usePaneResize } from "./pane-resize.ts";
import { NO_PANE_SPACE } from "./pane-space.ts";
import { buildPaneTitleMenu } from "./pane-title-menu.ts";
import { type PaneViewMode, usePaneViewMode } from "./pane-view-mode.ts";
import { PaneApprovalBar } from "./PaneApprovalBar.tsx";
import { PaneChromeBody } from "./PaneChromeBody.tsx";
import {
  PaneBottomBar,
  type PaneConnectionIssue,
  PaneObservingBar,
  PaneUploadBar,
} from "./PaneInPaneBars.tsx";
import { type PaneSurroundings, PaneTitleRow } from "./PaneTitleRow.tsx";

/**
 * How long a pane observes before it says so. One that opens observes until it is measured, then takes
 * control (ADR-0095); a message for that moment would make the terminal shorter and resize its program twice.
 */
const OBSERVING_SETTLE_MS = 300;

/** A pane drawn outside the stage, as fixtures do. */
const ALONE: PaneSurroundings = {
  space: () => NO_PANE_SPACE,
  split: () => false,
  tucked: () => [],
  files: null,
};

export interface PaneChromeProps {
  readonly paneId: string;
  readonly layout: Accessor<LayoutShellSnapshot>;
  readonly snapshot?: ShellSignals;
  readonly stageHidden?: Accessor<boolean>;
  /** Optional per-pane slice override (for isolated fixtures/tests). Defaults to `SigoProjection.paneChrome(paneId)`. */
  readonly paneSlice?: Accessor<PaneChromeSliceVm>;
  /** Space, neighbors and Files of this pane; the stage passes them. */
  readonly around?: PaneSurroundings;
  /** Says that the pane's computer is offline, for fixtures. The Space in front says it otherwise. */
  readonly offline?: Accessor<boolean>;
  /** Optional active file upload / transfer notice for this pane. */
  readonly transfer?: Accessor<PaneTransferNotice | null>;
  /** What waits on every computer, for fixtures. */
  readonly inbox?: Accessor<SidebarInboxSliceVm | undefined>;
  /** Optional test hook to skip opening the modal native OS popup while still recording probe state. */
  readonly skipNativeMenuPopup?: boolean;
  /** Optional override forcing the 55% source dim wash visible (for design fixtures). */
  readonly dragSourceOverride?: Accessor<boolean>;
}

function dispatchLayout(intent: LayoutCommand): void {
  void SigoLayout.dispatch(intent).catch(() => {
    // Non-fatal in standalone fixtures without a connected core.
  });
}

function dispatchShell(intent: ShellCommand): void {
  void SigoShell.dispatch(intent).catch(() => {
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
  const around = props.around ?? ALONE;
  const renaming = signal(false);
  const renameDraft = signal("");
  const projectedSliceAccessor = signal<Accessor<PaneChromeSliceVm> | undefined>(undefined);

  if (!props.paneSlice) {
    void SigoProjection.paneChrome(props.paneId)
      .then((sig) => {
        projectedSliceAccessor.set(sig);
      })
      .catch(() => {
        // Standalone fixtures may not boot the projection runtime; fall back to layout snapshot.
      });
  }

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
    const livePane = props.snapshot?.panes().find((entry) => entry.paneId === props.paneId);
    return fallbackPaneSliceFromLegacy(props.paneId, layoutPane, livePane);
  });

  const livePane = computed<PaneSummarySnapshot | undefined>(() =>
    props.snapshot?.panes().find((entry) => entry.paneId === props.paneId),
  );

  const terminalId = computed(() => slice().terminalId);
  const fontSizePx = computed(
    () => livePane()?.fontSizePx ?? props.snapshot?.terminal().terminalFontSizePx ?? 13,
  );
  const offline = computed(() => {
    if (props.offline) return props.offline();
    const { computer, computerOnline } = around.space();
    return computer !== "" && !computerOnline;
  });

  const chatAvailable = computed(() => slice().program.chatAvailable);
  const viewMode = usePaneViewMode(props.paneId, terminalId, chatAvailable);

  const hiddenByStage = computed(() => Boolean(props.stageHidden?.()));
  const paneVisible = computed(() => !hiddenByStage() && slice().visible);
  const filePath = computed(() => slice().filePath ?? "");
  const environmentId = computed(() => slice().environmentId);
  const coreId = computed(() => slice().coreId);
  const isFilePane = computed(() => filePath().length > 0);
  const showTerminal = computed(() => paneVisible() && !isFilePane() && viewMode() === "terminal");
  const showChat = computed(() => paneVisible() && !isFilePane() && viewMode() === "chat");
  effect(() => (showChat() ? keepNoticesAboveField() : undefined));

  const focused = computed(() => slice().focused);
  const solo = computed(() => slice().split.solo);
  const exited = computed(() => slice().exited);
  const exitCode = computed<number | null>(() => slice().exitCode ?? null);
  // Sigo opens panes without taking control; a terminal that nobody controls needs no notice.
  const observing = computed(
    () => slice().controlState === "Observing" && slice().otherHolder.trim().length > 0,
  );
  const observingSettled = signal(false);
  effect(() => {
    if (!observing()) return;
    const timer = setTimeout(() => observingSettled.set(true), OBSERVING_SETTLE_MS);
    return () => {
      clearTimeout(timer);
      observingSettled.set(false);
    };
  });
  const connectionIssue = computed<PaneConnectionIssue | null>(() => {
    if (offline()) {
      const { computer, computerSeenAtMs } = around.space();
      return {
        title: `${computer || "This computer"} is offline`,
        detail: `${offlineLook(computerSeenAtMs)} Its agents keep running.`,
      };
    }
    const pane = livePane();
    if (
      !exited() &&
      showTerminal() &&
      pane?.terminalId === terminalId() &&
      pane.controlState === "Unmounted"
    )
      return {
        title: "This terminal is not connected",
        detail: "What you see may be old. Its program keeps running.",
      };
    return null;
  });
  const keyboardStatus = computed(() => {
    if (!props.snapshot || !showTerminal() || connectionIssue() || exited()) return "";
    return paneKeyboardStatus(livePane(), terminalId());
  });
  const otherHolder = computed(() => slice().otherHolder);
  const agentEntry = entryOf(watchInbox(props.inbox), () => ({
    environmentId: environmentId(),
    coreId: coreId(),
    terminalId: terminalId(),
  }));
  const isAgent = computed(() => slice().program.isAgent);
  const agentKey = computed<string | null>(
    () => slice().program.programKey ?? slice().program.programName ?? null,
  );
  const title = computed(() => {
    const current = slice();
    if (current.title.length > 0) return current.title;
    if (current.filePath && current.filePath.length > 0) {
      const segments = current.filePath.split("/");
      return segments[segments.length - 1] || current.filePath;
    }
    return current.terminalId || props.paneId;
  });
  const focusSurface = computed(() => resolvePaneFocusSurface(focused(), solo()));
  const isDragSource = computed(
    () => Boolean(props.dragSourceOverride?.()) || activePaneDrag()?.paneId === props.paneId,
  );

  const paneDragPayload = computed<PaneDragPayload | undefined>(() => {
    if (solo() || around.tucked().length > 0 || offline()) return undefined;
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

  const openPaneMenu = (at?: Point) => {
    if (resize.active()) return;
    const current = slice();
    const agent = agentEntry();
    const copyableTerminalId = formatCopyTerminalId(
      current.terminalId,
      current.location.isRemoteMachine,
      current.location.machineName,
    );
    const items = buildPaneTitleMenu(
      {
        space: around.space(),
        tucked: around.tucked(),
        terminalId: current.terminalId,
        copyableTerminalId,
        fontSizePx: fontSizePx(),
        split: current.split.solo ? "none" : current.split.zoomed ? "hidden" : "shown",
        canShowChanges: around.files !== null,
        changes: around.files?.changes() ?? null,
        loan: agent ? loanRow(agent, nativeLendActions) : null,
      },
      {
        show: (paneId) => dispatchLayout({ type: "focusPane", paneId }),
        rename: startRename,
        split: (direction) =>
          dispatchLayout({ type: "createSplit", paneId: props.paneId, direction }),
        openWorktree: (spaceId) => dispatchLayout({ type: "selectSpace", spaceId }),
        pickWorktree: openWorktreePicker,
        showChanges: () => around.files?.showChanges(),
        insertFile: () => dispatchLayout({ type: "insertFile", paneId: props.paneId }),
        copyTerminalId: () => copyTerminalId(copyableTerminalId),
        resize: resize.begin,
        stepFontSize: (direction) => dispatchShell({ type: "stepTerminalFontSize", direction }),
        close: handleClosePane,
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
    void SigoLayout.dispatch({ type: "rerunPane", paneId: props.paneId }).catch((error: unknown) =>
      toast({
        tone: "danger",
        title: `Could not run ${title()} again`,
        description: error instanceof Error ? error.message : "Open a new terminal instead.",
      }),
    );
  };

  const handleClosePane = () => {
    dispatchLayout({ type: "closePane", paneId: props.paneId });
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
      onContextMenu={(event) => {
        // The terminal decides about a Ctrl+click: its program may take it. If not, it comes back
        // as a right click.
        if (event.modifiers.control && showTerminal()) return;
        openPaneMenu(event.pagePosition);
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
        entry={agentEntry}
        onTakeBack={nativeLendActions.takeBack}
        onFocus={focusThisPane}
        onSetViewMode={setViewMode}
        onOpenMenu={openPaneMenu}
        onCancelResize={resize.cancel}
        onSaveResize={resize.save}
        onOnlyThisOne={() => dispatchLayout({ type: "toggleZoomPane" })}
        onShow={(paneId) => dispatchLayout({ type: "focusPane", paneId })}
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
        focused={focused}
        livePane={livePane}
        terminalId={terminalId}
        computer={() => around.space().computer || slice().location.machineName || ""}
        folder={() => slice().cwd || around.space().folder}
        isLocal={() => around.space().isLocal}
        onViewChanges={around.files ? around.files.showChanges : null}
        onSurfaceRef={(node) => surfaceRef.set(node)}
        onFocusTerminal={focusTerminalSurface}
        keyboardStatus={keyboardStatus}
      />

      <PaneApprovalBar
        paneId={props.paneId}
        terminal={() => ({
          environmentId: environmentId(),
          coreId: coreId(),
          terminalId: terminalId(),
        })}
        shown={() => showTerminal() && !offline() && !exited()}
        {...(props.inbox && { inbox: props.inbox })}
      />
      <PaneUploadBar paneId={props.paneId} transfer={() => props.transfer?.() ?? null} />
      <PaneObservingBar
        paneId={props.paneId}
        observing={() => observing() && observingSettled() && keyboardStatus() === ""}
        otherHolder={otherHolder}
        onTakeControl={handleTakeControl}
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

      <PaneDragSourceDim paneId={props.paneId} active={isDragSource} />
    </View>
  );
}

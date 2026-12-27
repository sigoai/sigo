import { cleanup, computed, effect, signal, View } from "nsh";
import { SigoShortcuts } from "sigo-native";

import { watchDeviceApprovals } from "./account/device-approvals.ts";
import { watchUnreachedComputers } from "./account/sign-out-notice.ts";
import { describeService, hasComputerNotice } from "./computer/computer-format.ts";
import { StartupRecoveryView } from "./computer/StartupRecoveryView.tsx";
import type { DesktopShellProps } from "./desktop-shell-props.ts";
import {
  DeskOverlayRoot,
  resolveMainStageSlots,
  resolveRightRailSlot,
} from "./desktop-shell-slots.tsx";
import { behindFile, type FilesView, FilesViewButtons, watchChangesSheet } from "./files/index.ts";
import { countNeedsYou, inFront, nextWaiting } from "./inbox/needs-you.ts";
import { openSettings } from "./settings/index.ts";
import {
  CARD_GAP,
  SIDEBAR_OPEN_WIDTH,
  type CoreLostPhase,
  DEFAULT_SIDEBAR_CHROME,
  DeskMainStage,
  DeskRightRailHost,
  type DeskShellChromeContext,
  DeskSidebarDrawer,
  DeskSidebarToggle,
  type EmptyWorkKind,
  type MainStageMode,
  nativeShellChromeActions,
  resolveLeadInset,
  resolveNarrowWindowLayout,
  resolveTabInset,
  resolveWorkArea,
  TAB_STRIP_HEIGHT,
} from "./shell/index.ts";
import { spaceRefKey } from "./shell/space-ref.ts";
import { terminalInFront } from "./shell/terminal-ref.ts";
import {
  registerComponentCommand,
  rightPanelInFront,
  useRightPanelCommands,
} from "./shortcuts/index.ts";
import { DeskSidebar } from "./sidebar/index.ts";
import { nativeSidebarActions } from "./sidebar/sidebar-actions.ts";
import { stageKind, stageRoute } from "./web-surface/index.ts";
import type { ScratchStageBounds } from "./workbench/scratch/scratch-sheet-model.ts";
import { type StripFiles, TabStrip } from "./workbench/tabs/index.ts";

/**
 * Single persistent native `DeskShell` (`DeskShell.dc.html`, decisions 0058, 0159, 0168 and 0179,
 * `DU-001`, `DU-002`, SIGO-1104).
 *
 * The sidebar, the tabs of the Space in front, a work area of cards (panes, a Web page, or an
 * empty page), an optional Files card and the overlay root. Panes and the Web surface are hidden,
 * never unmounted, while the window is open.
 */
export function DesktopShell(props: DesktopShellProps) {
  const chrome = computed(() => props.sidebarChrome?.() ?? DEFAULT_SIDEBAR_CHROME);
  const chromeActions = props.chromeActions ?? nativeShellChromeActions;
  const sidebarManualOverlayOpen = signal(false);
  const newTerminalOpen = signal(Boolean(props.shortcuts?.().dialogs.newTerminalDialogOpen));
  const shellSize = signal({ width: 0, height: 0 });

  // Sync `DeskNewTerminal` visibility with Rust `SigoShortcuts` state (driven by the native
  // menu, Command palette `New terminal…`, and shortcut bindings for `new-terminal`).
  let lastShortcutNewTerminalOpen = Boolean(props.shortcuts?.().dialogs.newTerminalDialogOpen);
  effect(() => {
    const snap = props.shortcuts?.();
    if (!snap) return;
    if (snap.dialogs.newTerminalDialogOpen === lastShortcutNewTerminalOpen) return;
    lastShortcutNewTerminalOpen = snap.dialogs.newTerminalDialogOpen;
    newTerminalOpen.set(snap.dialogs.newTerminalDialogOpen);
  });

  const windowWidth = computed(() => props.windowWidth?.() ?? 1280);
  const fullScreen = computed(
    () => Boolean(props.fullScreen?.()) || Boolean(props.layout?.().fullScreen),
  );
  const webSurfaceActive = computed(() => stageKind(props.webSurface?.()) === "page");
  const webPeekActive = computed(() => props.webSurface?.().presentation.kind === "peek");
  /** Another computer in front works on, whatever this one does. */
  const service = computed(() => {
    const spaces = props.sidebarSpaces?.();
    const front = spaces?.computers.find(
      ({ environmentId }) => environmentId === spaces.activeEnvironmentId,
    );
    return front && !front.isSelf ? undefined : props.computerSnapshot?.().service;
  });
  const recovering = computed(() => {
    const now = service();
    return Boolean(now && describeService(now)?.page);
  });

  const narrowLayout = computed(() =>
    resolveNarrowWindowLayout({
      windowWidth: windowWidth(),
      sidebarUserCollapsed: chrome().sidebarCollapsed,
      sidebarManualOverlayOpen: sidebarManualOverlayOpen(),
      rightRailOpen: chrome().filesRailOpen,
    }),
  );

  const corePhase = computed<CoreLostPhase>(() => {
    const snap = props.computerSnapshot?.();
    if (!snap || snap.transport === "plannedRestart") return "connected";
    if (snap.transport === "reconnecting" || snap.corePhase === "reconnecting")
      return "reconnecting";
    if (snap.corePhase === "warning") return "warning";
    if (snap.corePhase === "grace") return "grace";
    return "connected";
  });

  /** Why there are no panes to show, or null when there are. */
  const emptyWork = computed<EmptyWorkKind | null>(() => {
    const kind = service()?.kind;
    if (kind === "loading" || kind === "starting") return "loading";
    if (props.computerSnapshot?.().corePhase === "not_found") return "noCore";
    const layout = props.layout?.();
    // A terminal that belongs to no Space is mounted but drawn nowhere, so only Spaces count.
    if (layout?.connected && layout.spaces.length > 0) {
      return layout.tabs.length === 0 ? "emptySpace" : null;
    }
    // Panes that are there stay in view while the connection comes back.
    if (!layout?.connected && props.snapshot.panes().length > 0) return null;
    const loading =
      props.snapshot.connection().connectionState !== "connected" || layout?.connected === false;
    return loading ? "loading" : "noSpace";
  });
  const emptyWorkKind = computed<EmptyWorkKind>(() => emptyWork() ?? "loading");

  const dimWorkbench = computed(() => corePhase() === "warning" || corePhase() === "reconnecting");

  const activeStageMode = computed<MainStageMode>(() => {
    if (webSurfaceActive()) return "webSurface";
    if (recovering()) return "recovery";
    if (emptyWork() === "noCore") return "emptyWork";
    if (dimWorkbench()) return "coreLost";
    return emptyWork() ? "emptyWork" : "workbench";
  });

  const sidebarMode = computed(() => narrowLayout().sidebarMode);
  const paneArea = computed(() => {
    const mode = activeStageMode();
    return mode === "workbench" || mode === "coreLost";
  });
  /** The tabs show above the panes, and above the empty page of a Space, where `+` stays. */
  const tabsShown = computed(
    () => paneArea() || (activeStageMode() === "emptyWork" && emptyWork() === "emptySpace"),
  );
  /** Beside the panes, and beside the empty page of a computer that is away, whose files are kept. */
  const railArea = computed(
    () =>
      paneArea() ||
      (activeStageMode() === "emptyWork" &&
        emptyWork() === "loading" &&
        Boolean(props.filesRail?.().offline)),
  );
  const rightRailMode = computed(() => (railArea() ? narrowLayout().rightRailMode : "closed"));
  const leadInset = computed(() => resolveLeadInset(sidebarMode() === "inline", fullScreen()));
  const stageBounds = computed<ScratchStageBounds | undefined>(() => {
    const size = shellSize();
    if (size.width <= 0 || size.height <= 0) return undefined;
    return resolveWorkArea({
      ...size,
      sidebarInline: sidebarMode() === "inline",
      rightRailInlineWidth: narrowLayout().rightRailInlineWidth,
    });
  });

  // Close the narrow-window sidebar overlay automatically if the window widens back to >= 820px.
  effect(() => {
    if (!narrowLayout().sidebarAutoCollapsed && sidebarManualOverlayOpen()) {
      sidebarManualOverlayOpen.set(false);
    }
  });

  const resolvedTheme = computed<"dark" | "light">(() => {
    const raw = props.windowChrome?.().theme ?? props.layout?.().theme ?? "dark";
    return raw === "light" ? "light" : "dark";
  });

  const handleToggleSidebar = () => {
    if (narrowLayout().sidebarAutoCollapsed) {
      sidebarManualOverlayOpen.set(!sidebarManualOverlayOpen());
      return;
    }
    chromeActions.toggleSidebar();
  };
  cleanup(
    registerComponentCommand("toggle-sidebar", () => {
      handleToggleSidebar();
      return true;
    }),
  );

  const setRightRailOpenState = (next: boolean) => {
    const spaceId = props.windowChrome?.().activeSpaceId || props.layout?.().activeSpaceId || "";
    chromeActions.setFilesRailOpen(next, spaceId);
  };

  const rightPanel = computed(() =>
    rightPanelInFront(props.webSurface?.(), props.layout?.(), chrome().filesRailOpen),
  );
  const handleToggleFiles = () => {
    if (railArea()) setRightRailOpenState(!chrome().filesRailOpen);
  };
  useRightPanelCommands(rightPanel, handleToggleFiles);

  const handleOpenSearch = () => {
    void SigoShortcuts.openPalette("all", props.windowChrome?.().activePaneId ?? "").catch(() => {
      // Non-fatal when shortcuts service is unavailable in standalone fixtures.
    });
  };

  const handleNewTerminalOpenChange = (open: boolean) => {
    newTerminalOpen.set(open);
    if (!props.shortcuts) return;
    const targetSpaceId = props.layout?.().activeSpaceId ?? "";
    void SigoShortcuts.setNewTerminalDialogState(open, open ? targetSpaceId : "").catch(() => {
      // Non-fatal in standalone fixtures.
    });
  };

  const handleOpenNewTerminal = () => handleNewTerminalOpenChange(true);

  const chromeContext: DeskShellChromeContext = {
    fullScreen,
    sidebarMode,
    rightRailMode,
    activeStageMode,
    onToggleSidebar: handleToggleSidebar,
    onToggleRightRail: handleToggleFiles,
    onOpenSettings: openSettings,
    onOpenSearch: handleOpenSearch,
  };

  watchUnreachedComputers(props.account);

  // Devices are let in on the Devices page of Settings; the account row leads there.
  const devices = watchDeviceApprovals(props.loadDeviceApprovals);
  const deviceWaiting = computed(() => devices().length > 0);
  const needsYou = computed(() => deviceWaiting() || countNeedsYou(props.sidebarInbox?.()) > 0);

  cleanup(
    registerComponentCommand("next-attention", () => {
      const surface = props.webSurface?.();
      // A card covers what is on the stage, so the card alone is in front.
      const here = surface?.dialog ? null : terminalInFront(props.layout?.(), paneArea());
      const page = surface?.dialog ? surface.activeRoute : stageRoute(surface);
      const next = nextWaiting(props.sidebarInbox?.(), inFront(here, page, props.sidebarBots?.()));
      if (next) nativeSidebarActions.openTarget(next.target);
      return true;
    }),
  );

  const filesView = computed<FilesView | null>(() => {
    if (rightRailMode() === "closed") return null;
    return props.filesRail?.().activeTab === "changes" ? "changes" : "files";
  });
  const showFilesView = (view: FilesView) => {
    chromeActions.setFilesRailView(view);
    if (!filesView()) setRightRailOpenState(true);
  };
  const files: StripFiles = {
    view: filesView,
    changedFiles: () => (filesView() ? (props.filesRail?.().changesFileCount ?? 0) : 0),
    press: (view) => {
      if (!railArea()) return;
      if (filesView() === view) setRightRailOpenState(false);
      else showFilesView(view);
    },
    showChanges: () => showFilesView("changes"),
    changes: () => {
      const rail = props.filesRail?.();
      if (!rail || rail.changesFileCount === 0) return null;
      const spaces = props.sidebarSpaces?.();
      if (!spaces) return null;
      const inFrontKey = spaceRefKey({
        environmentId: spaces.activeEnvironmentId,
        coreId: spaces.activeCoreId,
        spaceId: spaces.activeSpaceId,
      });
      if (spaceRefKey(rail) !== inFrontKey) return null;
      return { added: rail.changesAdded, removed: rail.changesRemoved };
    },
  };

  const stripFiles = props.filesRail || props.slots?.rightRail ? { files } : {};

  const resolvedMainStageSlots = resolveMainStageSlots({
    customSlots: props.slots?.mainStage,
    snapshot: props.snapshot,
    layout: props.layout,
    computerSnapshot: props.computerSnapshot,
    webSurface: props.webSurface,
    emptyWorkKind,
    corePhase,
    sidebarSpaces: props.sidebarSpaces,
    tabs: () =>
      props.tabBar ? (
        <TabStrip
          tabBar={props.tabBar}
          leadInset={() => resolveTabInset(sidebarMode() === "inline", fullScreen())}
          onOpenNewTerminal={handleOpenNewTerminal}
          {...(props.layout ? { layout: props.layout } : {})}
          {...(props.scratch ? { scratch: props.scratch } : {})}
          {...(props.sidebarInbox ? { inbox: props.sidebarInbox } : {})}
          {...stripFiles}
        />
      ) : null,
    ...stripFiles,
    onNewSpace: () =>
      nativeSidebarActions.createSpace(props.windowChrome?.().activeEnvironmentId || "local"),
    onOpenSettings: openSettings,
  });

  const resolvedRightRailSlot = resolveRightRailSlot(props);
  const changesSheet = watchChangesSheet(props.filesRail, props.filePeek);
  const behind = behindFile(props.filePeek, changesSheet, webSurfaceActive);

  return (
    <View
      testID="desktop-shell-root"
      class="relative flex-1 flex-col bg-surface-ground overflow-hidden"
      onLayout={(event) => {
        const { width, height } = event.bounds.size;
        if (width > 0 && height > 0) shellSize.set({ width, height });
      }}
    >
      <View class="flex-1 flex-col" style={{ filter: behind.window() ? "blur(8px)" : "none" }}>
        <View testID="desk-shell-body" class="relative flex-1 flex-row overflow-hidden">
          <DeskSidebarDrawer
            context={chromeContext}
            onDismissOverlay={() => sidebarManualOverlayOpen.set(false)}
          >
            {(ctx) =>
              props.slots?.sidebar ? (
                props.slots.sidebar(ctx)
              ) : props.sidebarSpaces ? (
                <DeskSidebar
                  spaces={props.sidebarSpaces}
                  computerFolds={() => chrome().computerFolds}
                  machineFolds={() => chrome().machineFolds}
                  stageMode={activeStageMode}
                  computerNotice={() => hasComputerNotice(props.computerSnapshot?.())}
                  onOpenNewTerminal={handleOpenNewTerminal}
                  onReveal={() => sidebarMode() === "collapsed" && handleToggleSidebar()}
                  deviceWaiting={deviceWaiting}
                  {...(props.sidebarInbox ? { inbox: props.sidebarInbox } : {})}
                  {...(props.sidebarBots ? { bots: props.sidebarBots } : {})}
                  {...(props.computers ? { computers: props.computers } : {})}
                  {...(props.webSurface ? { webSurface: props.webSurface } : {})}
                  {...(props.layout ? { layout: props.layout } : {})}
                  {...(props.account ? { account: props.account } : {})}
                  {...(props.scratch ? { scratch: props.scratch } : {})}
                />
              ) : null
            }
          </DeskSidebarDrawer>

          <DeskMainStage
            blurred={behind.panes}
            mode={activeStageMode}
            dimWorkbench={dimWorkbench}
            slots={resolvedMainStageSlots}
            webPeekActive={webPeekActive}
            hiddenWorkbenchRailWidth={() => (railArea() ? 0 : narrowLayout().rightRailInlineWidth)}
            besideSidebar={() => sidebarMode() === "inline"}
            tabs={tabsShown}
            leadInset={leadInset}
            onePane={() => narrowLayout().onePane}
            recovery={() =>
              props.computerSnapshot ? (
                <StartupRecoveryView
                  snapshot={props.computerSnapshot}
                  {...(props.updaterSnapshot ? { updaterSnapshot: props.updaterSnapshot } : {})}
                />
              ) : null
            }
          />

          <DeskRightRailHost
            mode={rightRailMode}
            pageLeft={() => (sidebarMode() === "inline" ? SIDEBAR_OPEN_WIDTH : CARD_GAP)}
            onClose={() => setRightRailOpenState(false)}
            {...(resolvedRightRailSlot ? { slot: resolvedRightRailSlot } : {})}
          />

          {/* Above the Files card too, whose buttons are at the end of it. */}
          <View
            testID="desk-tab-strip-host"
            class="absolute"
            style={{
              top: CARD_GAP,
              right: CARD_GAP,
              left: sidebarMode() === "inline" ? SIDEBAR_OPEN_WIDTH : CARD_GAP,
              height: TAB_STRIP_HEIGHT,
              visibility: tabsShown() ? "visible" : "hidden",
              pointerEvents: tabsShown() ? "auto" : "none",
            }}
          >
            {resolvedMainStageSlots.tabs?.()}
          </View>
          {/* A computer that is away has no tabs, but its kept files still have two views. */}
          {() =>
            railArea() && !tabsShown() ? (
              <View
                class="absolute flex-row items-center"
                style={{ top: CARD_GAP, right: CARD_GAP, height: TAB_STRIP_HEIGHT }}
              >
                <FilesViewButtons
                  view={files.view}
                  changedFiles={files.changedFiles}
                  words={() => true}
                  onPress={files.press}
                />
              </View>
            ) : null
          }
        </View>
        <DeskSidebarToggle context={chromeContext} needsYou={needsYou} />
      </View>

      <DeskOverlayRoot
        overlays={props.slots?.overlays}
        snapshot={props.snapshot}
        layout={props.layout}
        scratch={props.scratch}
        webSurface={props.webSurface}
        sidebarSpaces={props.sidebarSpaces}
        sidebarBots={props.sidebarBots}
        sidebarInbox={props.sidebarInbox}
        paletteIndex={props.paletteIndex}
        filePeek={props.filePeek}
        filesRail={props.filesRail}
        changesSheet={changesSheet}
        shortcuts={props.shortcuts}
        account={props.account}
        computerSnapshot={props.computerSnapshot}
        computers={props.computers}
        updaterSnapshot={props.updaterSnapshot}
        sidebarCollapsed={() => sidebarMode() !== "inline"}
        rightPanel={rightPanel}
        rightRailInlineWidth={() => (webPeekActive() ? narrowLayout().rightRailInlineWidth : 0)}
        coreLost={dimWorkbench}
        newTerminalOpen={newTerminalOpen}
        onNewTerminalOpenChange={handleNewTerminalOpenChange}
        resolvedTheme={resolvedTheme}
        windowWidth={windowWidth}
        stageBounds={stageBounds}
      />
    </View>
  );
}

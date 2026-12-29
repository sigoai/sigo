import { cleanup, computed, effect, signal, View } from "nsh";
import { SigoShortcuts } from "sigo-native";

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
import { openNextWaiting } from "./inbox/next-waiting.ts";
import { waitingDevices } from "./inbox/request-card.ts";
import { Navigation } from "./navigation/Navigation.tsx";
import { returning, useReturnToPlace } from "./navigation/return-to-place.ts";
import { openSettings } from "./settings/index.ts";
import { filesWidth, setFilesWidth } from "./shell/files-width.ts";
import {
  CARD_GAP,
  corePhaseOf,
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
  resolvePageLeft,
  resolveTabInset,
  resolveWorkArea,
  TAB_STRIP_HEIGHT,
} from "./shell/index.ts";
import { createSidebarOverlay } from "./shell/sidebar-overlay.ts";
import { spaceKeyInFront, spaceRefKey } from "./shell/space-ref.ts";
import { terminalInFront } from "./shell/terminal-ref.ts";
import {
  registerComponentCommand,
  rightPanelInFront,
  useRightPanelCommands,
} from "./shortcuts/index.ts";
import { choosingActions } from "./sidebar/choosing-actions.ts";
import { DeskSidebar } from "./sidebar/index.ts";
import { nativeSidebarActions } from "./sidebar/sidebar-actions.ts";
import { pageInFront, stageKind } from "./web-surface/index.ts";
import type { ScratchStageBounds } from "./workbench/scratch/scratch-sheet-model.ts";
import { type StripFiles, TabStrip } from "./workbench/tabs/index.ts";

/**
 * Single persistent native `DeskShell` (`DeskShell.dc.html`, decisions 0058, 0159, 0168 and 0179,
 * `DU-001`, `DU-002`, SIGO-1104).
 *
 * The navigation, the list of its Place, the tabs of the Space in front, a work area of cards
 * (panes, a Web page, or an empty page), an optional Files card and the overlay root. Panes and the
 * Web surface are hidden, never unmounted, while the window is open.
 */
export function DesktopShell(props: DesktopShellProps) {
  const chrome = computed(() => props.sidebarChrome?.() ?? DEFAULT_SIDEBAR_CHROME);
  const chromeActions = props.chromeActions ?? nativeShellChromeActions;
  const overlay = createSidebarOverlay({ webSurface: () => props.webSurface?.() });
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
      sidebarManualOverlayOpen: overlay.isOpen(),
      rightRailOpen: chrome().filesRailOpen,
      filesWidth: filesWidth(),
    }),
  );

  const corePhase = computed(() => corePhaseOf(props.computerSnapshot?.()));

  /** Why there are no panes to show, or null when there are. */
  const emptyWork = computed<EmptyWorkKind | null>(() => {
    // The page that the app was left on comes, and the terminals behind it are not flashed.
    if (returning(props.webSurface?.())) return "loading";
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
  const listInline = computed(() => sidebarMode() === "inline");
  const pageLeft = computed(() => resolvePageLeft(listInline()));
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
  const leadInset = computed(() => resolveLeadInset(listInline()));
  const stageBounds = computed<ScratchStageBounds | undefined>(() => {
    const size = shellSize();
    if (size.width <= 0 || size.height <= 0) return undefined;
    return resolveWorkArea({
      ...size,
      sidebarInline: listInline(),
      rightRailInlineWidth: narrowLayout().rightRailInlineWidth,
    });
  });

  /** What is chosen in the list, or in the navigation beside it, is under the list. */
  const listActions = choosingActions(nativeSidebarActions, overlay.close);
  overlay.closeWhen(() => !narrowLayout().sidebarAutoCollapsed);

  const resolvedTheme = computed<"dark" | "light">(() => {
    const raw = props.windowChrome?.().theme ?? props.layout?.().theme ?? "dark";
    return raw === "light" ? "light" : "dark";
  });

  const handleToggleSidebar = () => {
    if (narrowLayout().sidebarAutoCollapsed) {
      overlay.toggle();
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
    overlay.close();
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
  useReturnToPlace(props.webSurface, props.sidebarBots, props.waiting);

  // Devices are let in on the Devices page of Settings; the account leads there.
  const deviceWaiting = computed(() => waitingDevices(props.waiting?.()).length > 0);

  cleanup(
    registerComponentCommand("next-attention", () => {
      const { card, page } = pageInFront(props.webSurface?.());
      const here = card ? null : terminalInFront(props.layout?.(), paneArea());
      void openNextWaiting({ terminal: here, page });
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
      if (spaceRefKey(rail) !== spaceKeyInFront(props.sidebarSpaces?.())) return null;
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
          leadInset={() => resolveTabInset(listInline())}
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
          <Navigation
            computerNotice={() => hasComputerNotice(props.computerSnapshot?.())}
            deviceWaiting={deviceWaiting}
            actions={listActions}
            {...(props.waiting ? { waiting: props.waiting } : {})}
            {...(props.sidebarBots ? { bots: props.sidebarBots } : {})}
            {...(props.webSurface ? { webSurface: props.webSurface } : {})}
            {...(props.account ? { account: props.account } : {})}
          />
          <DeskSidebarDrawer context={chromeContext} onDismissOverlay={overlay.dismiss}>
            {(ctx) =>
              props.slots?.sidebar ? (
                props.slots.sidebar(ctx)
              ) : props.sidebarSpaces ? (
                <DeskSidebar
                  spaces={props.sidebarSpaces}
                  computerFolds={() => chrome().computerFolds}
                  machineFolds={() => chrome().machineFolds}
                  stageMode={activeStageMode}
                  actions={listActions}
                  onOpenNewTerminal={handleOpenNewTerminal}
                  onReveal={() => sidebarMode() === "collapsed" && handleToggleSidebar()}
                  {...(props.waiting ? { waiting: props.waiting } : {})}
                  {...(props.sidebarInbox ? { inbox: props.sidebarInbox } : {})}
                  {...(props.sidebarBots ? { bots: props.sidebarBots } : {})}
                  {...(props.computers ? { computers: props.computers } : {})}
                  {...(props.webSurface ? { webSurface: props.webSurface } : {})}
                  {...(props.layout ? { layout: props.layout } : {})}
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
            width={() => narrowLayout().filesWidth}
            maxWidth={() => narrowLayout().filesMaxWidth}
            onResize={setFilesWidth}
            pageLeft={pageLeft}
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
              left: pageLeft(),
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
        <DeskSidebarToggle context={chromeContext} />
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
        waiting={props.waiting}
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

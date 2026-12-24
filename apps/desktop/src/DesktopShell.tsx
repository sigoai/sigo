import { type Accessor, cleanup, computed, effect, signal, View } from "nsh";
import {
  type AccountSnapshot,
  SigoAccount,
  type ComputerSnapshot,
  type ComputersSnapshot,
  type FilePeekSliceVm,
  type FilesRailSliceVm,
  type InboxDeviceApproval,
  type LayoutShellSnapshot,
  type PaletteIndexSliceVm,
  type ScratchSnapshot,
  type ShellSnapshot,
  type ShortcutsSnapshot,
  type SidebarBotsSliceVm,
  type SidebarInboxSliceVm,
  type SidebarSpacesSliceVm,
  SigoFiles,
  SigoLayout,
  SigoShortcuts,
  type TabBarSliceVm,
  type UpdaterSnapshot,
  type WebSurfaceSnapshot,
  type WindowChromeSliceVm,
} from "sigo-native";

import { watchDeviceApprovals } from "./account/device-approvals.ts";
import { watchUnreachedComputers } from "./account/sign-out-notice.ts";
import { hasComputerNotice } from "./computer/computer-format.ts";
import { StartupRecoveryView } from "./computer/StartupRecoveryView.tsx";
import {
  DeskOverlayRoot,
  resolveMainStageSlots,
  resolveRightRailSlot,
} from "./desktop-shell-slots.tsx";
import { nextWaiting } from "./inbox/needs-you.ts";
import { openSettings } from "./settings/index.ts";
import {
  CARD_GAP,
  SIDEBAR_OPEN_WIDTH,
  type CoreLostPhase,
  DeskMainStage,
  DeskRightRailHost,
  type DeskShellChromeContext,
  type DeskShellSlots,
  DeskSidebarDrawer,
  DeskSidebarToggle,
  type EmptyWorkKind,
  type MainStageMode,
  resolveLeadInset,
  resolveNarrowWindowLayout,
  resolveTabInset,
  resolveWorkArea,
  TAB_STRIP_HEIGHT,
} from "./shell/index.ts";
import { registerComponentCommand } from "./shortcuts/index.ts";
import { countNeedsYou, DeskSidebar } from "./sidebar/index.ts";
import { nativeSidebarActions, openInboxEntry } from "./sidebar/sidebar-actions.ts";
import type { ScratchStageBounds } from "./workbench/scratch/scratch-sheet-model.ts";
import { type StripFiles, TabStrip } from "./workbench/tabs/index.ts";

export interface DesktopShellProps {
  readonly snapshot: Accessor<ShellSnapshot>;
  readonly windowChrome?: Accessor<WindowChromeSliceVm>;
  readonly sidebarSpaces?: Accessor<SidebarSpacesSliceVm>;
  readonly sidebarBots?: Accessor<SidebarBotsSliceVm>;
  readonly sidebarInbox?: Accessor<SidebarInboxSliceVm>;
  readonly paletteIndex?: Accessor<PaletteIndexSliceVm>;
  readonly filesRail?: Accessor<FilesRailSliceVm>;
  readonly filePeek?: Accessor<FilePeekSliceVm>;
  readonly layout?: Accessor<LayoutShellSnapshot>;
  /** The tabs of the Space in front. */
  readonly tabBar?: Accessor<TabBarSliceVm>;
  readonly account?: Accessor<AccountSnapshot>;
  readonly computers?: Accessor<ComputersSnapshot>;
  readonly updaterSnapshot?: Accessor<UpdaterSnapshot>;
  readonly computerSnapshot?: Accessor<ComputerSnapshot>;
  readonly shortcuts?: Accessor<ShortcutsSnapshot>;
  readonly scratch?: Accessor<ScratchSnapshot>;
  readonly webSurface?: Accessor<WebSurfaceSnapshot>;
  readonly windowWidth?: Accessor<number>;
  readonly fullScreen?: Accessor<boolean>;
  /** Asks for the devices that wait for approval on this computer. */
  readonly loadDeviceApprovals?: () => Promise<readonly InboxDeviceApproval[]>;
  readonly slots?: DeskShellSlots;
}

/**
 * Single persistent native `DeskShell` (`DeskShell.dc.html`, decisions 0058, 0159, 0168 and 0179,
 * `DU-001`, `DU-002`, SIGO-1104).
 *
 * The sidebar, the tabs of the Space in front, a work area of cards (panes, a Web page, or an
 * empty page), an optional Files card and the overlay root. Panes and the Web surface are hidden,
 * never unmounted, while the window is open.
 */
export function DesktopShell(props: DesktopShellProps) {
  const sidebarUserCollapsed = signal(Boolean(props.layout?.().sidebarCollapsed));
  const sidebarManualOverlayOpen = signal(false);
  const rightRailOpen = signal(false);
  const newTerminalOpen = signal(false);
  const shellSize = signal({ width: 0, height: 0 });

  // Sync `DeskNewTerminal` visibility with Rust `SigoShortcuts` state (driven by the native
  // menu, Command palette `New terminal...`, and shortcut bindings for `new-terminal`).
  let lastShortcutNewTerminalOpen = Boolean(props.shortcuts?.().newTerminalDialogOpen);
  effect(() => {
    const snap = props.shortcuts?.();
    if (!snap) return;
    if (snap.newTerminalDialogOpen === lastShortcutNewTerminalOpen) return;
    lastShortcutNewTerminalOpen = snap.newTerminalDialogOpen;
    newTerminalOpen.set(snap.newTerminalDialogOpen);
  });

  // Keep user-collapsed state synced with layout intents dispatched from Rust/shortcuts.
  let lastLayoutCollapsed = Boolean(props.layout?.().sidebarCollapsed);
  effect(() => {
    const next = Boolean(props.layout?.().sidebarCollapsed);
    if (next === lastLayoutCollapsed) return;
    lastLayoutCollapsed = next;
    sidebarUserCollapsed.set(next);
  });

  const windowWidth = computed(() => props.windowWidth?.() ?? 1280);
  const fullScreen = computed(
    () => Boolean(props.fullScreen?.()) || Boolean(props.layout?.().fullScreen),
  );
  const webSurfaceActive = computed(() => props.webSurface?.().presentation.kind === "page");
  const webPeekActive = computed(() => props.webSurface?.().presentation.kind === "peek");
  const recovering = computed(() => Boolean(props.computerSnapshot?.().startupRecovery));

  const narrowLayout = computed(() =>
    resolveNarrowWindowLayout({
      windowWidth: windowWidth(),
      sidebarUserCollapsed: sidebarUserCollapsed(),
      sidebarManualOverlayOpen: sidebarManualOverlayOpen(),
      rightRailOpen: rightRailOpen(),
    }),
  );

  const corePhase = computed<CoreLostPhase>(() => {
    const snap = props.computerSnapshot?.();
    if (!snap || snap.plannedRestartInFlight) return "connected";
    if (snap.transportBannerVisible || snap.corePhase === "reconnecting") return "reconnecting";
    if (snap.corePhase === "warning") return "warning";
    if (snap.corePhase === "grace") return "grace";
    return "connected";
  });

  /** Why there are no panes to show, or null when there are. */
  const emptyWork = computed<EmptyWorkKind | null>(() => {
    if (props.computerSnapshot?.().corePhase === "not_found") return "noCore";
    const layout = props.layout?.();
    // A terminal that belongs to no Space is mounted but drawn nowhere, so only Spaces count.
    if (layout?.connected && layout.spaces.length > 0) {
      return layout.tabs.length === 0 ? "emptySpace" : null;
    }
    // Panes that are there stay in view while the connection comes back.
    if (!layout?.connected && props.snapshot().panes.length > 0) return null;
    const loading = props.snapshot().connectionState !== "connected" || layout?.connected === false;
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
  const rightRailMode = computed(() => (paneArea() ? narrowLayout().rightRailMode : "closed"));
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
    const next = !sidebarUserCollapsed();
    sidebarUserCollapsed.set(next);
    void SigoLayout.dispatch(JSON.stringify({ type: "toggleSidebar" })).catch(() => {
      // Non-fatal when local core is not connected (e.g., standalone shell fixtures).
    });
  };

  const setRightRailOpenState = (next: boolean) => {
    rightRailOpen.set(next);
    if (props.filesRail) {
      const envId = props.windowChrome?.().activeEnvironmentId || "local";
      const spaceId = props.windowChrome?.().activeSpaceId || props.layout?.().activeSpaceId || "";
      try {
        SigoFiles.setRailOpen(next, envId, spaceId);
      } catch {
        // Non-fatal in standalone fixtures.
      }
    }
  };

  const handleToggleRightRail = () => {
    if (paneArea()) setRightRailOpenState(!rightRailOpen());
  };

  // Files is the only right rail surface, so both commands toggle it.
  const toggleRightRailCommand = () => {
    handleToggleRightRail();
    return true;
  };
  cleanup(registerComponentCommand("toggle-files", toggleRightRailCommand));
  cleanup(registerComponentCommand("toggle-right-panel", toggleRightRailCommand));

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
    onToggleRightRail: handleToggleRightRail,
    onOpenSettings: openSettings,
    onOpenSearch: handleOpenSearch,
  };

  watchUnreachedComputers(props.account, () => SigoAccount.dismissUnreachedComputers());

  // Devices are let in on the Devices page of Settings; the account row leads there.
  const devices = watchDeviceApprovals(props.loadDeviceApprovals);
  const deviceWaiting = computed(() => devices().length > 0);
  const needsYou = computed(() => deviceWaiting() || countNeedsYou(props.sidebarInbox?.()) > 0);

  cleanup(
    registerComponentCommand("next-attention", () => {
      const layout = props.layout?.();
      const here = layout?.peek.open
        ? layout.peek.terminalId
        : paneArea()
          ? layout?.panes.find((pane) => pane.focused)?.terminalId
          : "";
      const next = nextWaiting(props.sidebarInbox?.(), here ?? "");
      if (next) openInboxEntry(nativeSidebarActions, next, props.sidebarBots?.());
      return true;
    }),
  );

  const files: StripFiles = {
    open: () => rightRailMode() !== "closed",
    toggle: handleToggleRightRail,
    showChanges: () => {
      setRightRailOpenState(true);
      SigoFiles.setRailTab("changes");
    },
    changes: () => {
      const rail = props.filesRail?.();
      if (!rail || rail.changesFileCount === 0) return null;
      if (rail.spaceId !== props.sidebarSpaces?.().activeSpaceId) return null;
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

  const resolvedRightRailSlot = resolveRightRailSlot({
    customSlot: props.slots?.rightRail,
    filesRail: props.filesRail,
  });

  return (
    <View
      testID="desktop-shell-root"
      class="relative flex-1 flex-col bg-surface-ground overflow-hidden"
      onLayout={(event) => {
        const { width, height } = event.bounds.size;
        if (width > 0 && height > 0) shellSize.set({ width, height });
      }}
    >
      <View class="flex-1 flex-col">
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
                  stageMode={activeStageMode}
                  computerNotice={() => hasComputerNotice(props.computerSnapshot?.())}
                  onOpenNewTerminal={handleOpenNewTerminal}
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
            mode={activeStageMode}
            dimWorkbench={dimWorkbench}
            slots={resolvedMainStageSlots}
            webPeekActive={webPeekActive}
            hiddenWorkbenchRailWidth={() => (paneArea() ? 0 : narrowLayout().rightRailInlineWidth)}
            leftInset={() => (sidebarMode() === "inline" ? 0 : CARD_GAP)}
            tabs={tabsShown}
            leadInset={leadInset}
            onePane={() => narrowLayout().onePane}
            recovery={() =>
              props.computerSnapshot ? (
                <StartupRecoveryView
                  snapshot={props.computerSnapshot}
                  inMainStage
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

          {/* Above the Files card too, whose button is at the end of it. */}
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
        </View>
        <DeskSidebarToggle context={chromeContext} needsYou={needsYou} />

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
          shortcuts={props.shortcuts}
          account={props.account}
          computerSnapshot={props.computerSnapshot}
          computers={props.computers}
          updaterSnapshot={props.updaterSnapshot}
          sidebarCollapsed={() => sidebarMode() !== "inline"}
          rightRailInlineWidth={() => (webPeekActive() ? narrowLayout().rightRailInlineWidth : 0)}
          coreLost={dimWorkbench}
          newTerminalOpen={newTerminalOpen}
          onNewTerminalOpenChange={handleNewTerminalOpenChange}
          resolvedTheme={resolvedTheme}
          windowWidth={windowWidth}
          stageBounds={stageBounds}
        />
      </View>
    </View>
  );
}

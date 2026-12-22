import { type Accessor, cleanup, computed, effect, signal, View } from "nsh";
import {
  type AccountSnapshot,
  type ComputerSnapshot,
  type ComputersSnapshot,
  type FilePeekSliceVm,
  type FilesRailSliceVm,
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

import { hasComputerNotice } from "./computer/computer-format.ts";
import { StartupRecoveryView } from "./computer/StartupRecoveryView.tsx";
import {
  DeskOverlayRoot,
  resolveMainStageSlots,
  resolveRightRailSlot,
  resolveSidebarSlots,
  resolveTitleBarSlots,
} from "./desktop-shell-slots.tsx";
import { openSettings } from "./settings/index.ts";
import {
  type CoreLostPhase,
  DEFAULT_RIGHT_RAIL_WIDTH,
  DeskMainStage,
  DeskRightRailHost,
  type DeskShellChromeContext,
  type DeskShellSlots,
  DeskSidebarDrawer,
  DeskTitleBar,
  type EmptyWorkKind,
  type MainStageMode,
  resolveNarrowWindowLayout,
} from "./shell/index.ts";
import { registerComponentCommand } from "./shortcuts/index.ts";
import type { ScratchStageBounds } from "./workbench/scratch/scratch-sheet-model.ts";

export interface DesktopShellProps {
  readonly snapshot: Accessor<ShellSnapshot>;
  readonly windowChrome?: Accessor<WindowChromeSliceVm>;
  readonly sidebarSpaces?: Accessor<SidebarSpacesSliceVm>;
  readonly sidebarBots?: Accessor<SidebarBotsSliceVm>;
  readonly sidebarInbox?: Accessor<SidebarInboxSliceVm>;
  readonly tabBar?: Accessor<TabBarSliceVm>;
  readonly paletteIndex?: Accessor<PaletteIndexSliceVm>;
  readonly filesRail?: Accessor<FilesRailSliceVm>;
  readonly filePeek?: Accessor<FilePeekSliceVm>;
  readonly layout?: Accessor<LayoutShellSnapshot>;
  readonly account?: Accessor<AccountSnapshot>;
  readonly computers?: Accessor<ComputersSnapshot>;
  readonly updaterSnapshot?: Accessor<UpdaterSnapshot>;
  readonly computerSnapshot?: Accessor<ComputerSnapshot>;
  readonly shortcuts?: Accessor<ShortcutsSnapshot>;
  readonly scratch?: Accessor<ScratchSnapshot>;
  readonly webSurface?: Accessor<WebSurfaceSnapshot>;
  readonly windowWidth?: Accessor<number>;
  readonly windowOpen?: Accessor<boolean>;
  readonly fullScreen?: Accessor<boolean>;
  readonly slots?: DeskShellSlots;
}

/** Computes pane-grid bounds inside the 44px titlebar/resizable rail shell (`DeskShell.dc.html`). */
function resolveStageBounds(
  shellWidth: number,
  shellHeight: number,
  sidebarInlineWidth: number,
  rightRailInlineWidth: number,
): ScratchStageBounds | undefined {
  const padding = 6;
  const titleBarHeight = 44;
  const x = sidebarInlineWidth + padding;
  const y = titleBarHeight;
  const width = shellWidth - sidebarInlineWidth - rightRailInlineWidth - padding * 2;
  const height = shellHeight - titleBarHeight - padding;
  if (width <= 0 || height <= 0) return undefined;
  return { x, y, width, height };
}

/**
 * Single persistent native `DeskShell` (`DeskShell.dc.html`, Decisions 0058 / 0158 / 0159,
 * `DU-001`, `DU-002`, SIGO-1104).
 *
 * Always renders the 44px fused TitleBar, 264px flat drawer Sidebar, persistent Main Stage
 * (Workbench / `DeskStateEmptyWork` / `DeskStateCoreLost` / demand-allocated Web surface --
 * hidden after first open, never unmounted while the window is open), optional Right Rail slot,
 * and Overlay root.
 */
export function DesktopShell(props: DesktopShellProps) {
  const sidebarUserCollapsed = signal(Boolean(props.layout?.().sidebarCollapsed));
  const sidebarManualOverlayOpen = signal(false);
  const rightRailOpen = signal(false);
  const rightRailWidth = signal(DEFAULT_RIGHT_RAIL_WIDTH);
  const addPhoneOpen = signal(false);
  effect(() => {
    if (props.windowOpen?.() === false) addPhoneOpen.set(false);
  });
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
      rightRailWidth: rightRailWidth(),
    }),
  );

  const sidebarMode = computed(() => narrowLayout().sidebarMode);
  const rightRailMode = computed(() =>
    webSurfaceActive() || recovering() ? "closed" : narrowLayout().rightRailMode,
  );
  const stageBounds = computed<ScratchStageBounds | undefined>(() => {
    const size = shellSize();
    if (size.width <= 0 || size.height <= 0) return undefined;
    const layout = narrowLayout();
    return resolveStageBounds(
      size.width,
      size.height,
      layout.sidebarInlineWidth,
      layout.rightRailInlineWidth,
    );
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

  const activeSpaceName = computed(
    () =>
      props.windowChrome?.().activeSpaceName ||
      props.tabBar?.().spaceName ||
      props.layout?.().spaces.find((s) => s.active)?.name ||
      "Space",
  );

  const hasWorkbench = computed(
    () =>
      props.snapshot().panes.length > 0 ||
      Boolean(props.layout && props.layout().connected && props.layout().spaces.length > 0),
  );

  const corePhase = computed<CoreLostPhase>(() => {
    const snap = props.computerSnapshot?.();
    if (!snap || snap.plannedRestartInFlight) return "connected";
    if (snap.transportBannerVisible || snap.corePhase === "reconnecting") return "reconnecting";
    if (snap.corePhase === "warning") return "warning";
    if (snap.corePhase === "grace") return "grace";
    return "connected";
  });

  const emptyWorkKind = computed<EmptyWorkKind>(() => {
    if (props.computerSnapshot?.().corePhase === "not_found") return "noCore";
    if (
      props.snapshot().connectionState !== "connected" ||
      (props.layout && !props.layout().connected)
    ) {
      return "loading";
    }
    return "noTerminals";
  });

  const activeStageMode = computed<MainStageMode>(() => {
    if (webSurfaceActive()) return "webSurface";
    if (recovering()) return "recovery";
    if (props.computerSnapshot?.().corePhase === "not_found") return "emptyWork";
    if (corePhase() === "warning" || corePhase() === "reconnecting") return "coreLost";
    if (!hasWorkbench()) return "emptyWork";
    return "workbench";
  });

  const dimWorkbench = computed(() => corePhase() === "warning" || corePhase() === "reconnecting");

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
      const spaceId =
        props.windowChrome?.().activeSpaceId ||
        props.tabBar?.().spaceId ||
        props.layout?.().activeSpaceId ||
        "";
      try {
        SigoFiles.setRailOpen(next, envId, spaceId);
      } catch {
        // Non-fatal in standalone fixtures.
      }
    }
  };

  const handleToggleRightRail = () => {
    if (!webSurfaceActive()) setRightRailOpenState(!rightRailOpen());
  };

  // Files is the only right rail surface, so both commands toggle it.
  const toggleRightRailCommand = () => {
    handleToggleRightRail();
    return true;
  };
  cleanup(registerComponentCommand("toggle-files", toggleRightRailCommand));
  cleanup(registerComponentCommand("toggle-right-panel", toggleRightRailCommand));

  const handleOpenAddPhone = () => {
    addPhoneOpen.set(true);
  };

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

  const handleOpenNewTerminal = () => {
    handleNewTerminalOpenChange(true);
  };

  const chromeContext: DeskShellChromeContext = {
    fullScreen,
    sidebarMode,
    rightRailMode,
    activeSpaceName,
    activeStageMode,
    onToggleSidebar: handleToggleSidebar,
    onToggleRightRail: handleToggleRightRail,
    onOpenSettings: openSettings,
    onOpenSearch: handleOpenSearch,
  };

  const activeSpaceId = computed(
    () =>
      props.windowChrome?.().activeSpaceId ||
      props.tabBar?.().spaceId ||
      props.layout?.().activeSpaceId ||
      "",
  );

  const viewerPresence = computed(
    () => props.tabBar?.().viewerPresence || props.windowChrome?.().viewerPresence || "",
  );

  const directoryFreshness = computed(
    () =>
      props.tabBar?.().directoryFreshness || props.windowChrome?.().directoryFreshness || "fresh",
  );

  const activeWebRoute = computed(() =>
    webSurfaceActive() ? (props.webSurface?.().activeRoute ?? "") : "",
  );

  const resolvedTitleBarSlots = resolveTitleBarSlots({
    customSlots: props.slots?.titleBar,
    activeSpaceId,
    activeSpaceName,
    viewerPresence,
    directoryFreshness,
    tabBar: props.tabBar,
    layout: props.layout,
    scratch: props.scratch,
    onOpenNewTerminal: handleOpenNewTerminal,
  });

  const resolvedSidebarSlots = resolveSidebarSlots({
    customSlots: props.slots?.sidebar,
    sidebarBots: props.sidebarBots,
    sidebarSpaces: props.sidebarSpaces,
    sidebarInbox: props.sidebarInbox,
    computers: props.computers,
    activeWebRoute,
    webSurface: props.webSurface,
    resolvedTheme,
    onOpenSettings: openSettings,
    onOpenAddPhone: handleOpenAddPhone,
    onOpenAccountAndDevices: () => openSettings("account"),
    onOpenComputer: () => openSettings("computer"),
    computerNotice: () => hasComputerNotice(props.computerSnapshot?.()),
  });

  const resolvedMainStageSlots = resolveMainStageSlots({
    customSlots: props.slots?.mainStage,
    snapshot: props.snapshot,
    layout: props.layout,
    computerSnapshot: props.computerSnapshot,
    webSurface: props.webSurface,
    emptyWorkKind,
    corePhase,
    onNewTerminal: handleOpenNewTerminal,
    onOpenSettings: openSettings,
  });

  const resolvedRightRailSlot = resolveRightRailSlot({
    customSlot: props.slots?.rightRail,
    filesRail: props.filesRail,
    width: rightRailWidth,
    onWidthChange: (nextWidth) => rightRailWidth.set(nextWidth),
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
            slots={resolvedSidebarSlots}
            onDismissOverlay={() => sidebarManualOverlayOpen.set(false)}
          />

          <DeskMainStage
            mode={activeStageMode}
            dimWorkbench={dimWorkbench}
            slots={resolvedMainStageSlots}
            webPeekActive={webPeekActive}
            hiddenWorkbenchRailWidth={() =>
              webSurfaceActive() || recovering() ? narrowLayout().rightRailInlineWidth : 0
            }
            recovery={() =>
              props.computerSnapshot ? (
                <StartupRecoveryView
                  snapshot={props.computerSnapshot}
                  inMainStage
                  {...(props.updaterSnapshot ? { updaterSnapshot: props.updaterSnapshot } : {})}
                />
              ) : null
            }
            webHeaderInset={() => (sidebarMode() === "inline" ? 0 : fullScreen() ? 52 : 120)}
          />

          <DeskRightRailHost
            mode={rightRailMode}
            inlineWidth={() => narrowLayout().rightRailInlineWidth}
            overlayWidth={() => narrowLayout().rightRailOverlayWidth}
            onClose={() => setRightRailOpenState(false)}
            {...(resolvedRightRailSlot ? { slot: resolvedRightRailSlot } : {})}
          />
        </View>
        <DeskTitleBar context={chromeContext} slots={resolvedTitleBarSlots} />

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
          addPhoneOpen={addPhoneOpen}
          onAddPhoneOpenChange={(next) => addPhoneOpen.set(next)}
          resolvedTheme={resolvedTheme}
          windowWidth={windowWidth}
          stageBounds={stageBounds}
        />
      </View>
    </View>
  );
}

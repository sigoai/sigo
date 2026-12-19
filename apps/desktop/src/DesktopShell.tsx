import { type Accessor, computed, effect, signal, View } from "nsh";
import {
  type AccountSnapshot,
  type ComputerSnapshot,
  type ComputersSnapshot,
  type LayoutShellSnapshot,
  type PaletteIndexSliceVm,
  type ScratchSnapshot,
  type ShellSnapshot,
  type ShortcutsSnapshot,
  type SidebarBotsSliceVm,
  type SidebarInboxSliceVm,
  type SidebarSpacesSliceVm,
  SigoLayout,
  SigoShortcuts,
  type TabBarSliceVm,
  type UpdaterSnapshot,
  type WebSurfaceSnapshot,
  type WindowChromeSliceVm,
} from "sigo-native";

import { SensitiveActionDialog } from "./account/index.ts";
import {
  resolveMainStageSlots,
  resolveSidebarSlots,
  resolveTitleBarSlots,
} from "./desktop-shell-slots.tsx";
import { CommandPaletteOverlay } from "./palette/index.ts";
import {
  AddPhoneDialog,
  type DesktopSettingsPageSlots,
  type DesktopSettingsSection,
  normalizeDesktopSettingsSection,
  SettingsDialog,
} from "./settings/index.ts";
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
import { DesktopShortcutsBootstrap } from "./shortcuts/index.ts";
import { UpdatePrompts } from "./updater/UpdatePrompts.tsx";
import { DeskWorkbenchOverlays } from "./workbench/overlays/DeskWorkbenchOverlays.tsx";

export interface DesktopShellProps {
  readonly snapshot: Accessor<ShellSnapshot>;
  readonly windowChrome?: Accessor<WindowChromeSliceVm>;
  readonly sidebarSpaces?: Accessor<SidebarSpacesSliceVm>;
  readonly sidebarBots?: Accessor<SidebarBotsSliceVm>;
  readonly sidebarInbox?: Accessor<SidebarInboxSliceVm>;
  readonly tabBar?: Accessor<TabBarSliceVm>;
  readonly paletteIndex?: Accessor<PaletteIndexSliceVm>;
  readonly layout?: Accessor<LayoutShellSnapshot>;
  readonly account?: Accessor<AccountSnapshot>;
  readonly computers?: Accessor<ComputersSnapshot>;
  readonly updaterSnapshot?: Accessor<UpdaterSnapshot>;
  readonly computerSnapshot?: Accessor<ComputerSnapshot>;
  readonly shortcuts?: Accessor<ShortcutsSnapshot>;
  readonly scratch?: Accessor<ScratchSnapshot>;
  readonly webSurface?: Accessor<WebSurfaceSnapshot>;
  readonly windowWidth?: Accessor<number>;
  readonly fullScreen?: Accessor<boolean>;
  readonly slots?: DeskShellSlots;
  /** Optional Stage 5 (`SIGO-1120`) page overrides for `plan`, `models`, and `tokens`. */
  readonly settingsPageSlots?: DesktopSettingsPageSlots;
}

/**
 * Single persistent native `DeskShell` (`DeskShell.dc.html`, Decisions 0058 / 0158 / 0159,
 * `DU-001`, `DU-002`, SIGO-1104).
 *
 * Always renders the 44px fused TitleBar, 264px flat drawer Sidebar, persistent Main Stage
 * (Workbench / `DeskStateEmptyWork` / `DeskStateCoreLost` / resident Web surface -- hidden,
 * never unmounted), optional Right Rail slot, and Overlay root.
 */
export function DesktopShell(props: DesktopShellProps) {
  const sidebarUserCollapsed = signal(Boolean(props.layout?.().sidebarCollapsed));
  const sidebarManualOverlayOpen = signal(false);
  const rightRailOpen = signal(false);
  const rightRailWidth = signal(DEFAULT_RIGHT_RAIL_WIDTH);
  const settingsOpen = signal(Boolean(props.shortcuts?.().settingsOpen));
  const settingsSection = signal<DesktopSettingsSection>(
    normalizeDesktopSettingsSection(
      props.shortcuts?.().settingsSection,
      props.account?.().phase === "signedIn",
    ),
  );
  const settingsRestorePaneId = signal("");
  const addPhoneOpen = signal(false);
  const newTerminalOpen = signal(false);

  // Sync Settings dialog visibility and target section with Rust `SigoShortcuts` state
  // (driven by Cmd+, shortcut, Command palette `open-settings-page`, and tray menu).
  let lastShortcutSettingsOpen = Boolean(props.shortcuts?.().settingsOpen);
  effect(() => {
    const snap = props.shortcuts?.();
    if (!snap) return;
    if (snap.settingsSection) {
      settingsSection.set(
        normalizeDesktopSettingsSection(
          snap.settingsSection,
          props.account?.().phase === "signedIn",
        ),
      );
    }
    if (snap.settingsOpen !== lastShortcutSettingsOpen) {
      lastShortcutSettingsOpen = snap.settingsOpen;
      if (snap.settingsOpen) {
        settingsRestorePaneId.set(props.windowChrome?.().activePaneId ?? "");
      }
      settingsOpen.set(snap.settingsOpen);
    }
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
  const rightRailMode = computed(() => narrowLayout().rightRailMode);

  // Close the narrow-window sidebar overlay automatically if the window widens back to >= 820px.
  effect(() => {
    if (!narrowLayout().sidebarAutoCollapsed && sidebarManualOverlayOpen()) {
      sidebarManualOverlayOpen.set(false);
    }
  });

  const resolvedTheme = computed<"dark" | "light">(() => {
    const raw = props.webSurface?.().resolvedTheme ?? props.layout?.().theme ?? "dark";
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

  const webSurfaceActive = computed(() =>
    Boolean(props.webSurface && props.webSurface().visible && !props.webSurface().peekOpen),
  );

  const corePhase = computed<CoreLostPhase>(() => {
    const snap = props.computerSnapshot?.();
    if (!snap || snap.plannedRestartInFlight) return "connected";
    if (snap.transportBannerVisible || snap.corePhase === "reconnecting") return "reconnecting";
    if (snap.corePhase === "warning") return "warning";
    if (snap.corePhase === "grace") return "grace";
    return "connected";
  });

  const emptyWorkKind = computed<EmptyWorkKind>(() =>
    props.computerSnapshot?.().corePhase === "not_found" ? "noCore" : "noTerminals",
  );

  const activeStageMode = computed<MainStageMode>(() => {
    if (webSurfaceActive()) return "webSurface";
    if (props.computerSnapshot?.().corePhase === "not_found") return "emptyWork";
    if (!hasWorkbench()) return "emptyWork";
    if (corePhase() === "warning" || corePhase() === "reconnecting") return "coreLost";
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

  const handleToggleRightRail = () => {
    rightRailOpen.set(!rightRailOpen());
  };

  const handleOpenSettingsSection = (section?: DesktopSettingsSection) => {
    if (section) {
      settingsSection.set(section);
    }
    settingsRestorePaneId.set(props.windowChrome?.().activePaneId ?? "");
    settingsOpen.set(true);
    if (props.shortcuts) {
      void SigoShortcuts.setSettingsState(true, section ?? settingsSection()).catch(() => {
        // Non-fatal in standalone fixtures.
      });
    }
  };

  const handleOpenSettings = () => {
    handleOpenSettingsSection();
  };

  const handleOpenAddPhone = () => {
    addPhoneOpen.set(true);
  };

  const handleOpenAccountAndDevices = () => {
    handleOpenSettingsSection("account");
  };

  const handleOpenSearch = () => {
    void SigoShortcuts.openPalette("all", props.windowChrome?.().activePaneId ?? "").catch(() => {
      // Non-fatal when shortcuts service is unavailable in standalone fixtures.
    });
  };

  const handleOpenNewTerminal = () => {
    newTerminalOpen.set(true);
  };

  const chromeContext: DeskShellChromeContext = {
    fullScreen,
    sidebarMode,
    rightRailMode,
    activeSpaceName,
    activeStageMode,
    onToggleSidebar: handleToggleSidebar,
    onToggleRightRail: handleToggleRightRail,
    onOpenSettings: handleOpenSettings,
    onOpenSearch: handleOpenSearch,
    onNewTerminal: handleOpenNewTerminal,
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
  });

  const resolvedSidebarSlots = resolveSidebarSlots({
    customSlots: props.slots?.sidebar,
    sidebarBots: props.sidebarBots,
    sidebarSpaces: props.sidebarSpaces,
    sidebarInbox: props.sidebarInbox,
    computers: props.computers,
    activeWebRoute,
    resolvedTheme,
    onOpenSettings: handleOpenSettings,
    onOpenAddPhone: handleOpenAddPhone,
    onOpenAccountAndDevices: handleOpenAccountAndDevices,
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
    onOpenSettings: handleOpenSettings,
  });

  return (
    <View
      testID="desktop-shell-root"
      class="relative flex-1 flex-col bg-surface-ground overflow-hidden"
    >
      <DeskTitleBar context={chromeContext} slots={resolvedTitleBarSlots} />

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
        />

        <DeskRightRailHost
          mode={rightRailMode}
          inlineWidth={() => narrowLayout().rightRailInlineWidth}
          overlayWidth={() => narrowLayout().rightRailOverlayWidth}
          onClose={() => rightRailOpen.set(false)}
          {...(props.slots?.rightRail ? { slot: props.slots.rightRail } : {})}
        />
      </View>

      <View
        testID="desk-overlay-root"
        class="absolute inset-0 z-40"
        style={{ pointerEvents: "box-none" }}
      >
        <DeskWorkbenchOverlays
          snapshot={props.snapshot}
          sidebarCollapsed={() => sidebarMode() !== "inline"}
          coreLost={dimWorkbench}
          resolvedTheme={resolvedTheme}
          newTerminalOpen={newTerminalOpen}
          onNewTerminalOpenChange={(next) => newTerminalOpen.set(next)}
          {...(props.layout ? { layout: props.layout } : {})}
          {...(props.scratch ? { scratch: props.scratch } : {})}
          {...(props.webSurface ? { webSurface: props.webSurface } : {})}
          {...(props.sidebarSpaces ? { sidebarSpaces: props.sidebarSpaces } : {})}
          {...(props.sidebarInbox ? { sidebarInbox: props.sidebarInbox } : {})}
          {...(props.slots?.overlays ? { slots: props.slots.overlays } : {})}
        />

        {props.slots?.overlays?.commandPalette ? (
          props.slots.overlays.commandPalette()
        ) : props.shortcuts ? (
          <CommandPaletteOverlay
            shortcuts={props.shortcuts}
            signedIn={() => props.account?.().phase === "signedIn"}
            {...(props.layout ? { layout: props.layout } : {})}
            {...(props.paletteIndex ? { paletteIndex: props.paletteIndex } : {})}
          />
        ) : null}

        {props.slots?.overlays?.settingsDialog ? (
          props.slots.overlays.settingsDialog({
            open: settingsOpen,
            onOpenChange: (next) => settingsOpen.set(next),
          })
        ) : (
          <SettingsDialog
            open={settingsOpen}
            onOpenChange={(next) => settingsOpen.set(next)}
            initialSection={settingsSection}
            restorePaneId={settingsRestorePaneId}
            theme={resolvedTheme}
            snapshot={props.snapshot}
            {...(props.layout ? { layout: props.layout } : {})}
            {...(props.account ? { account: props.account } : {})}
            {...(props.computerSnapshot ? { computerSnapshot: props.computerSnapshot } : {})}
            {...(props.computers ? { computers: props.computers } : {})}
            {...(props.updaterSnapshot ? { updaterSnapshot: props.updaterSnapshot } : {})}
            {...(props.shortcuts ? { shortcuts: props.shortcuts } : {})}
            {...(props.webSurface ? { webSurface: props.webSurface } : {})}
            {...(props.settingsPageSlots ? { pageSlots: props.settingsPageSlots } : {})}
          />
        )}

        <AddPhoneDialog
          open={addPhoneOpen}
          onOpenChange={(next) => addPhoneOpen.set(next)}
          {...(props.account ? { account: props.account } : {})}
        />

        {props.account ? (
          <SensitiveActionDialog account={props.account} theme={resolvedTheme} />
        ) : null}

        {props.updaterSnapshot ? (
          <UpdatePrompts
            snapshot={props.updaterSnapshot}
            theme={resolvedTheme}
            showSettings={() => false}
          />
        ) : null}

        {props.shortcuts ? (
          <DesktopShortcutsBootstrap
            shortcuts={props.shortcuts}
            {...(props.layout ? { layout: props.layout } : {})}
          />
        ) : null}
      </View>
    </View>
  );
}

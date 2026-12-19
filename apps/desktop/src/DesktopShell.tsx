import { type Accessor, computed, effect, signal, View } from "nsh";
import {
  type AccountSnapshot,
  type ComputerSnapshot,
  type ComputersSnapshot,
  type LayoutShellSnapshot,
  type ScratchSnapshot,
  type ShellSnapshot,
  type ShortcutsSnapshot,
  type SidebarInboxSliceVm,
  type SidebarSpacesSliceVm,
  SigoComputer,
  SigoLayout,
  SigoShortcuts,
  type TabBarSliceVm,
  type UpdaterSnapshot,
  type WebSurfaceSnapshot,
  type WindowChromeSliceVm,
} from "sigo-native";

import { SensitiveActionDialog } from "./account/index.ts";
import { InboxPanel } from "./inbox/index.ts";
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
  DefaultSidebarSpaces,
  DeskMainStage,
  DeskRightRailHost,
  type DeskShellChromeContext,
  type DeskShellSlots,
  DeskSidebarDrawer,
  DeskStateCoreLostView,
  DeskStateEmptyWorkView,
  DeskTitleBar,
  type EmptyWorkKind,
  type MainStageMode,
  resolveNarrowWindowLayout,
} from "./shell/index.ts";
import { DesktopShortcutsBootstrap } from "./shortcuts/index.ts";
import { ToastViewport } from "./ui/index.ts";
import { UpdatePrompts } from "./updater/UpdatePrompts.tsx";
import { ExplainerPeek, WebSurfaceView } from "./web-surface/index.ts";
import { UndoCloseToast } from "./workbench/chrome/UndoCloseToast.tsx";
import { TerminalPeekOverlay } from "./workbench/peek/TerminalPeekOverlay.tsx";
import { ScratchSheet } from "./workbench/scratch/ScratchSheet.tsx";
import { SplitTree } from "./workbench/split/SplitTree.tsx";
import { TabBar } from "./workbench/tabs/TabBar.tsx";
import { WorktreePickerOverlay } from "./workbench/worktree/WorktreePickerOverlay.tsx";

export interface DesktopShellProps {
  readonly snapshot: Accessor<ShellSnapshot>;
  readonly windowChrome?: Accessor<WindowChromeSliceVm>;
  readonly sidebarSpaces?: Accessor<SidebarSpacesSliceVm>;
  readonly sidebarInbox?: Accessor<SidebarInboxSliceVm>;
  readonly tabBar?: Accessor<TabBarSliceVm>;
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

function dispatchNewTerminal() {
  void SigoLayout.dispatch(JSON.stringify({ type: "createTab" })).catch(() => {
    // Non-fatal when local core is not connected.
  });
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

  const handleOpenSettings = () => {
    settingsRestorePaneId.set(props.windowChrome?.().activePaneId ?? "");
    settingsOpen.set(true);
    if (props.shortcuts) {
      void SigoShortcuts.setSettingsState(true, settingsSection()).catch(() => {
        // Non-fatal in standalone fixtures.
      });
    }
  };

  const handleOpenSearch = () => {
    void SigoShortcuts.openPalette("all", props.windowChrome?.().activePaneId ?? "").catch(() => {
      // Non-fatal when shortcuts service is unavailable in standalone fixtures.
    });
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
    onNewTerminal: dispatchNewTerminal,
  };

  const resolvedTitleBarSlots = {
    ...(props.slots?.titleBar?.leading ? { leading: props.slots.titleBar.leading } : {}),
    tabs:
      props.slots?.titleBar?.tabs ??
      (() => (props.layout ? <TabBar layout={props.layout} /> : null)),
    ...(props.slots?.titleBar?.trailing ? { trailing: props.slots.titleBar.trailing } : {}),
  };

  const resolvedSidebarSlots = {
    ...(props.slots?.sidebar?.search ? { search: props.slots.sidebar.search } : {}),
    ...(props.slots?.sidebar?.bots ? { bots: props.slots.sidebar.bots } : {}),
    spaces:
      props.slots?.sidebar?.spaces ??
      (() => (props.sidebarSpaces ? <DefaultSidebarSpaces spaces={props.sidebarSpaces} /> : null)),
    inbox:
      props.slots?.sidebar?.inbox ??
      (() =>
        props.sidebarInbox ? (
          <InboxPanel inbox={props.sidebarInbox} theme={resolvedTheme()} />
        ) : null),
    ...(props.slots?.sidebar?.explainers ? { explainers: props.slots.sidebar.explainers } : {}),
    ...(props.slots?.sidebar?.footer ? { footer: props.slots.sidebar.footer } : {}),
  };

  const resolvedMainStageSlots = {
    workbench:
      props.slots?.mainStage?.workbench ??
      ((stageProps: { readonly hidden: Accessor<boolean> }) =>
        props.layout ? (
          <SplitTree
            layout={props.layout}
            snapshot={props.snapshot}
            stageHidden={stageProps.hidden}
          />
        ) : null),
    emptyWork:
      props.slots?.mainStage?.emptyWork ??
      (() => (
        <DeskStateEmptyWorkView
          kind={emptyWorkKind}
          onNewTerminal={dispatchNewTerminal}
          onFindAgain={() => {
            void SigoComputer.retry();
          }}
          onOpenSettings={handleOpenSettings}
        />
      )),
    coreLost:
      props.slots?.mainStage?.coreLost ??
      (() => (
        <DeskStateCoreLostView
          phase={corePhase}
          socketPath={() => props.computerSnapshot?.().coreSocket ?? ""}
          onRetry={() => {
            void SigoComputer.retry();
          }}
          onUseAnotherSocket={handleOpenSettings}
        />
      )),
    webSurface:
      props.slots?.mainStage?.webSurface ??
      ((surfaceProps: { readonly active: Accessor<boolean> }) =>
        props.webSurface ? (
          <WebSurfaceView webSurface={props.webSurface} active={surfaceProps.active} />
        ) : null),
  };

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
        {props.slots?.overlays?.worktreePicker ? (
          props.slots.overlays.worktreePicker()
        ) : props.layout ? (
          <WorktreePickerOverlay layout={props.layout} />
        ) : null}

        {props.slots?.overlays?.scratchSheet ? (
          props.slots.overlays.scratchSheet()
        ) : props.scratch ? (
          <ScratchSheet scratch={props.scratch} snapshot={props.snapshot} theme={resolvedTheme()} />
        ) : null}

        {props.slots?.overlays?.peek ? (
          props.slots.overlays.peek()
        ) : (
          <>
            {props.layout ? <TerminalPeekOverlay layout={props.layout} /> : null}
            {props.webSurface ? (
              <ExplainerPeek
                webSurface={props.webSurface}
                {...(props.layout ? { theme: () => props.layout!().theme } : {})}
              />
            ) : null}
          </>
        )}

        {props.slots?.overlays?.newTerminal ? props.slots.overlays.newTerminal() : null}

        {props.slots?.overlays?.commandPalette ? (
          props.slots.overlays.commandPalette()
        ) : props.shortcuts ? (
          <CommandPaletteOverlay
            shortcuts={props.shortcuts}
            {...(props.layout ? { layout: props.layout } : {})}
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

        {props.slots?.overlays?.toasts ? (
          props.slots.overlays.toasts()
        ) : (
          <>
            {props.layout ? <UndoCloseToast layout={props.layout} /> : null}
            <ToastViewport />
          </>
        )}
      </View>
    </View>
  );
}

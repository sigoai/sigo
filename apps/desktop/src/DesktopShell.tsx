import { type Accessor, cleanup, computed, effect, signal, View } from "nsh";
import { Application } from "nsh/desktop";
import {
  type AccountSnapshot,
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
} from "./desktop-shell-slots.tsx";
import {
  createHomeDraft,
  createHomeStore,
  type HomeActions,
  HomePage,
  nativeHomeActions,
  inFront,
  nextAsk,
  watchDeviceApprovals,
} from "./home/index.ts";
import { openSettings } from "./settings/index.ts";
import {
  CARD_GAP,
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
  resolveWorkArea,
} from "./shell/index.ts";
import { registerComponentCommand } from "./shortcuts/index.ts";
import { countNeedsYou, DeskSidebar } from "./sidebar/index.ts";
import { nativeSidebarActions } from "./sidebar/sidebar-actions.ts";
import type { PaneFiles } from "./workbench/chrome/PaneTitleRow.tsx";
import type { ScratchStageBounds } from "./workbench/scratch/scratch-sheet-model.ts";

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
  /** Replaces native calls of Home in tests and fixtures. */
  readonly homeActions?: Partial<HomeActions>;
  readonly slots?: DeskShellSlots;
}

/**
 * Single persistent native `DeskShell` (`DeskShell.dc.html`, decisions 0058, 0159, 0168 and 0169,
 * `DU-001`, `DU-002`, SIGO-1104).
 *
 * The sidebar, a work area of cards (panes, Home, a Web page, or what is missing), an optional
 * Files card and the overlay root. There is no top bar. Panes and the Web surface are hidden,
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
  const homeActive = computed(() => props.webSurface?.().presentation.kind === "home");
  const recovering = computed(() => Boolean(props.computerSnapshot?.().startupRecovery));

  const narrowLayout = computed(() =>
    resolveNarrowWindowLayout({
      windowWidth: windowWidth(),
      sidebarUserCollapsed: sidebarUserCollapsed(),
      sidebarManualOverlayOpen: sidebarManualOverlayOpen(),
      rightRailOpen: rightRailOpen(),
    }),
  );

  // A terminal that belongs to no Space is mounted but drawn nowhere, so only Spaces count.
  const hasWorkbench = computed(() =>
    props.layout?.().connected
      ? props.layout().spaces.length > 0
      : props.snapshot().panes.length > 0,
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
    props.computerSnapshot?.().corePhase === "not_found" ? "noCore" : "loading",
  );
  const loading = computed(
    () =>
      props.snapshot().connectionState !== "connected" ||
      Boolean(props.layout && !props.layout().connected),
  );

  const dimWorkbench = computed(() => corePhase() === "warning" || corePhase() === "reconnecting");

  const activeStageMode = computed<MainStageMode>(() => {
    if (webSurfaceActive()) return "webSurface";
    if (recovering()) return "recovery";
    if (emptyWorkKind() === "noCore") return "emptyWork";
    if (dimWorkbench()) return "coreLost";
    if (homeActive()) return "home";
    if (!hasWorkbench()) return loading() ? "emptyWork" : "home";
    return "workbench";
  });

  const sidebarMode = computed(() => narrowLayout().sidebarMode);
  const paneArea = computed(() => {
    const mode = activeStageMode();
    return mode === "workbench" || mode === "coreLost";
  });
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
    sidebarUserCollapsed.set(!sidebarUserCollapsed());
    void SigoLayout.dispatch(JSON.stringify({ type: "toggleSidebar" })).catch(() => {
      // Non-fatal when local core is not connected (e.g., standalone shell fixtures).
    });
  };

  const setRightRailOpenState = (next: boolean) => {
    rightRailOpen.set(next);
    if (props.filesRail) {
      const spaceId = props.windowChrome?.().activeSpaceId || props.layout?.().activeSpaceId || "";
      try {
        SigoFiles.setRailOpen(next, spaceId);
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

  const handleOpenNewTerminal = () => {
    handleNewTerminalOpenChange(true);
  };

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

  const homeActions: HomeActions = { ...nativeHomeActions, ...props.homeActions };
  const homeStore = createHomeStore({
    inbox: props.sidebarInbox,
    spaces: props.sidebarSpaces,
    devices: watchDeviceApprovals(props.loadDeviceApprovals),
    send: homeActions.send,
  });
  const homeDraft = createHomeDraft();
  cleanup(
    registerComponentCommand("home", () => {
      homeDraft.toField.set(true);
      return true;
    }),
  );
  // An answer that Home holds back is sent when the person leaves (decision 0173).
  // Sleep needs nothing: the agent sleeps with this computer, and the timer goes on after it.
  effect(() => {
    if (activeStageMode() !== "home") void homeStore.flush();
  });
  cleanup(Application.on("quit", homeStore.flush));
  const homeCovered = computed(
    () =>
      newTerminalOpen() || Boolean(props.scratch?.().open) || Boolean(props.layout?.().peek.open),
  );

  cleanup(
    registerComponentCommand("next-attention", () => {
      const layout = props.layout?.();
      const here = layout?.peek.open
        ? layout.peek.terminalId
        : paneArea()
          ? layout?.panes.find((pane) => pane.focused)?.terminalId
          : "";
      const page = webSurfaceActive() ? (props.webSurface?.().activeRoute ?? "") : "";
      const next = nextAsk(homeStore.cards(), inFront(here ?? "", page, props.sidebarBots?.()));
      if (next) homeActions.open(next.source);
      else if (needsYou()) nativeSidebarActions.openHome();
      return true;
    }),
  );

  const needsYou = computed(() => countNeedsYou(homeStore.inbox(), homeStore.deviceCount()) > 0);

  const paneFiles: PaneFiles = {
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

  const resolvedMainStageSlots = resolveMainStageSlots({
    customSlots: props.slots?.mainStage,
    snapshot: props.snapshot,
    layout: props.layout,
    computerSnapshot: props.computerSnapshot,
    webSurface: props.webSurface,
    emptyWorkKind,
    corePhase,
    sidebarSpaces: props.sidebarSpaces,
    files: props.filesRail || props.slots?.rightRail ? paneFiles : undefined,
    home: () => (
      <HomePage
        store={homeStore}
        draft={homeDraft}
        spaces={() => props.sidebarSpaces?.()}
        actions={homeActions}
        covered={homeCovered}
      />
    ),
    onOpenSettings: openSettings,
  });

  const resolvedRightRailSlot = resolveRightRailSlot({
    customSlot: props.slots?.rightRail,
    filesRail: props.filesRail,
    snapshot: props.snapshot,
    layout: props.layout,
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
                  onReveal={() => sidebarMode() === "collapsed" && handleToggleSidebar()}
                  deviceApprovals={homeStore.deviceCount}
                  {...(props.sidebarInbox ? { inbox: () => homeStore.inbox() } : {})}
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
            leadInset={leadInset}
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
            onClose={() => setRightRailOpenState(false)}
            {...(resolvedRightRailSlot ? { slot: resolvedRightRailSlot } : {})}
          />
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

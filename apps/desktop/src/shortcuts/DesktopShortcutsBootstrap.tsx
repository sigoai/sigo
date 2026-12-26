import { DESKTOP_COMMAND_IDS, type DesktopCommandId } from "@sigo/keymap";
import type { DesktopPageZoom } from "@sigo/keymap/desktop-contract";
import { type Accessor, computed, effect, keymap, untracked } from "nsh";
import { focusedWindow, Menu } from "nsh/desktop";
import {
  type LayoutShellSnapshot,
  type RuntimeSyncPayload,
  type ScratchSnapshot,
  type ShortcutsSnapshot,
  type SidebarChromeSnapshot,
  SigoComputer,
  SigoExplainerReady,
  SigoLayout,
  SigoScratch,
  SigoShortcuts,
  SigoShell,
  SigoUpdater,
  SigoWebSurface,
  type TerminalCommandQueue,
  type UpdaterSnapshot,
  type WebSurfaceSnapshot,
} from "sigo-native";

import { readyExplainerOn } from "../explainer-ready/ready-explainers.ts";
import { isLivePreviewWindow } from "../live-preview/index.ts";
import { openSettings, SETTINGS_WINDOW_ID } from "../settings/index.ts";
import { copyTerminalId } from "../workbench/copy-terminal-id.ts";
import {
  scratchMenuStateFromSnapshot,
  scratchOwnsFocus,
} from "../workbench/scratch/scratch-sheet-model.ts";
import {
  buildApplicationMenuTree,
  updateMenuItem,
  type UpdateMenuActions,
} from "./application-menu.ts";
import { runComponentCommand } from "./command-handlers.ts";
import { routeTerminalCreationCommand } from "./desktop-command-routing.ts";
import { createInstallCommand } from "./install-command.ts";
import {
  buildDesktopMenuItems,
  buildNshKeymapSpecs,
  buildTerminalEditBindings,
  buildTerminalPassKeystrokes,
  pageZoomForBinding,
  parseDesktopKeyboardPreferences,
  resolveDesktopBindings,
  toRegisteredBindingVm,
} from "./nsh-keymap.ts";
import { rightPanelInFront } from "./right-panel.ts";

export interface DesktopShortcutsBootstrapProps {
  readonly shortcuts: Accessor<ShortcutsSnapshot>;
  readonly layout?: Accessor<LayoutShellSnapshot>;
  readonly scratch?: Accessor<ScratchSnapshot>;
  readonly webSurface?: Accessor<WebSurfaceSnapshot>;
  readonly sidebarChrome?: Accessor<SidebarChromeSnapshot>;
  readonly updater?: Accessor<UpdaterSnapshot>;
  /** Workbench commands pressed while a native terminal owned the keyboard. */
  readonly terminalCommands?: Accessor<TerminalCommandQueue>;
}

function dispatchToPane(paneId: string, intent: Record<string, unknown>): void {
  if (!paneId) return;
  void SigoShell.dispatch(JSON.stringify({ ...intent, paneId })).catch(() => {
    // The pane can unmount between the press and the dispatch.
  });
}

/**
 * Executes a resolved Desktop Command ID against the native Rust controllers (`SigoLayout`,
 * `SigoShortcuts`, `SigoShell`) from either NSH `keymap.bind` or a native macOS menu click.
 */
export function runDesktopCommand(
  action: DesktopCommandId,
  layoutSnap: LayoutShellSnapshot | undefined,
  scratchSnap?: ScratchSnapshot,
): void {
  if (action === "copy" || action === "paste") {
    // The focused view (terminal, text field or Web surface) owns its clipboard behavior.
    Menu.perform(action);
    return;
  }
  const focused = focusedWindow();
  // These windows have no panes. A workbench command must not act behind them.
  if (focused && (focused.id === SETTINGS_WINDOW_ID || isLivePreviewWindow(focused.id))) {
    if (action === "close-pane" || action === "close-window") focused.close();
    else if (action === "settings") openSettings();
    else if (action === "keyboard-settings") openSettings("keyboard");
    return;
  }
  if (!layoutSnap?.paneResize?.paneId) {
    runWorkbenchCommand(action, layoutSnap, scratchSnap);
  } else if (action !== "resize-split") {
    // Any other Command keeps the sizes on screen, as a click elsewhere does (Decision 0183).
    void SigoLayout.dispatch(JSON.stringify({ type: "finishPaneResize" })).finally(() =>
      runWorkbenchCommand(action, layoutSnap, scratchSnap),
    );
  }
}

function runWorkbenchCommand(
  action: Exclude<DesktopCommandId, "copy" | "paste">,
  layoutSnap: LayoutShellSnapshot | undefined,
  scratchSnap: ScratchSnapshot | undefined,
): void {
  const focusedPaneId = layoutSnap?.focusedPaneId ?? "";
  switch (action) {
    case "command-palette":
      void SigoShortcuts.openPalette("", focusedPaneId);
      return;
    case "search-commands":
      void SigoShortcuts.openPalette("commands", focusedPaneId);
      return;
    case "search-spaces":
      void SigoShortcuts.openPalette("spaces", focusedPaneId);
      return;
    case "keyboard-settings":
      openSettings("keyboard");
      return;
    case "settings":
      openSettings();
      return;
    case "toggle-scratch":
      void SigoScratch.toggle();
      return;
    case "new-space":
      void SigoLayout.dispatch(JSON.stringify({ type: "createSpace" }));
      return;
    case "new-tab":
    case "new-terminal": {
      const route = routeTerminalCreationCommand(action, layoutSnap?.activeSpaceId ?? "");
      if (route.kind === "create-tab") {
        void SigoLayout.dispatch(JSON.stringify({ type: "createTab" }));
      } else if (route.kind === "open-dialog") {
        void SigoShortcuts.setNewTerminalDialogState(true, route.targetSpaceId);
      }
      return;
    }
    case "split-right":
      void SigoLayout.dispatch(JSON.stringify({ type: "createSplit", direction: "right" }));
      return;
    case "split-down":
      void SigoLayout.dispatch(JSON.stringify({ type: "createSplit", direction: "down" }));
      return;
    case "split-left":
      void SigoLayout.dispatch(JSON.stringify({ type: "createSplit", direction: "left" }));
      return;
    case "split-up":
      void SigoLayout.dispatch(JSON.stringify({ type: "createSplit", direction: "up" }));
      return;
    case "toggle-pane-zoom":
      if (scratchSnap?.open && scratchOwnsFocus(scratchSnap.focusTarget)) {
        void SigoScratch.toggleZoom().catch(() => {
          // Non-fatal when Scratch is unavailable in standalone fixtures.
        });
        return;
      }
      void SigoLayout.dispatch(JSON.stringify({ type: "toggleZoomPane" }));
      return;
    case "resize-split":
      void SigoLayout.dispatch(JSON.stringify({ type: "beginPaneResize" }));
      return;
    case "close-pane":
      void SigoLayout.dispatch(JSON.stringify({ type: "closePane" }));
      return;
    case "close-tab":
      void SigoLayout.dispatch(JSON.stringify({ type: "closeTab" }));
      return;
    case "reopen-closed":
      void SigoLayout.dispatch(JSON.stringify({ type: "reopenClosed" }));
      return;
    case "previous-tab":
      void SigoLayout.dispatch(JSON.stringify({ type: "stepTab", delta: -1 }));
      return;
    case "next-tab":
      void SigoLayout.dispatch(JSON.stringify({ type: "stepTab", delta: 1 }));
      return;
    case "previous-pane":
      void SigoLayout.dispatch(JSON.stringify({ type: "stepPaneFocus", delta: -1 }));
      return;
    case "next-pane":
      void SigoLayout.dispatch(JSON.stringify({ type: "stepPaneFocus", delta: 1 }));
      return;
    case "focus-pane-left":
      void SigoLayout.dispatch(JSON.stringify({ type: "focusPaneDirection", direction: "left" }));
      return;
    case "focus-pane-right":
      void SigoLayout.dispatch(JSON.stringify({ type: "focusPaneDirection", direction: "right" }));
      return;
    case "focus-pane-up":
      void SigoLayout.dispatch(JSON.stringify({ type: "focusPaneDirection", direction: "up" }));
      return;
    case "focus-pane-down":
      void SigoLayout.dispatch(JSON.stringify({ type: "focusPaneDirection", direction: "down" }));
      return;
    case "insert-file":
      void SigoLayout.dispatch(JSON.stringify({ type: "insertFile" })).catch(() => {
        // The native side already says why in the layout notice.
      });
      return;
    case "open-ready-explainer":
      SigoExplainerReady.open(focusedPaneId);
      return;
    case "copy-terminal-id":
      copyTerminalId();
      return;
    case "font-increase":
      void SigoShell.dispatch(JSON.stringify({ type: "stepTerminalFontSize", direction: 1 }));
      return;
    case "font-decrease":
      void SigoShell.dispatch(JSON.stringify({ type: "stepTerminalFontSize", direction: -1 }));
      return;
    case "font-reset":
      void SigoShell.dispatch(JSON.stringify({ type: "stepTerminalFontSize", direction: 0 }));
      return;
    case "terminal-search":
      // An open Peek covers the focused pane, so search the terminal the user sees.
      dispatchToPane(layoutSnap?.peek.open ? layoutSnap.peek.paneId : focusedPaneId, {
        type: "setPaneSearchOpen",
        open: true,
      });
      return;
    case "redraw-terminal":
      dispatchToPane(focusedPaneId, { type: "redrawPane" });
      return;
    case "scroll-page-up":
      dispatchToPane(focusedPaneId, { type: "scrollPane", target: "pageUp" });
      return;
    case "scroll-page-down":
      dispatchToPane(focusedPaneId, { type: "scrollPane", target: "pageDown" });
      return;
    case "scroll-top":
      dispatchToPane(focusedPaneId, { type: "scrollPane", target: "top" });
      return;
    case "scroll-bottom":
      dispatchToPane(focusedPaneId, { type: "scrollPane", target: "bottom" });
      return;
    case "close-window":
      focusedWindow()?.close();
      return;
    case "next-attention":
    case "toggle-sidebar":
    case "toggle-files":
    case "toggle-right-panel":
    case "rename-pane":
    case "rename-tab":
      runComponentCommand(action);
      return;
    case "select-tab-1":
    case "select-tab-2":
    case "select-tab-3":
    case "select-tab-4":
    case "select-tab-5":
    case "select-tab-6":
    case "select-tab-7":
    case "select-tab-8":
    case "select-last-tab": {
      const tabs = layoutSnap?.tabs ?? [];
      const target =
        action === "select-last-tab"
          ? tabs.at(-1)
          : tabs[Number(action.slice("select-tab-".length)) - 1];
      if (target) {
        void SigoLayout.dispatch(JSON.stringify({ type: "selectTab", tabId: target.id }));
      }
      return;
    }
    default:
      // Every catalog Command is handled above.
      action satisfies never;
  }
}

/** Zooms the Web content of the main window. The other windows ignore the request. */
function zoomPage(action: DesktopPageZoom): void {
  const id = focusedWindow()?.id ?? "";
  if (id !== SETTINGS_WINDOW_ID && !isLivePreviewWindow(id)) SigoWebSurface.zoomPage(action);
}

const updateMenuActions: UpdateMenuActions = {
  check: () => {
    // The answer shows in Settings, as it does for the menu bar item.
    openSettings("general");
    void SigoUpdater.checkForUpdates(true);
  },
  download: () => void SigoUpdater.downloadUpdate(),
  openDownloadPage: () => void SigoUpdater.openDownloadUrl(),
  installAndRestart: () => void SigoUpdater.installAndRestart(),
};

// Snapshot updates can retrigger this effect. Only send changes to the flat menu
// and keybinding rows, so publishing a new snapshot cannot create a feedback loop.
function sameRows<T extends object>(a: readonly T[], b: readonly T[]): boolean {
  return (
    a.length === b.length &&
    a.every((row, index) => {
      const other = b[index];
      return (
        other !== undefined &&
        Object.keys(row).every((key) => row[key as keyof T] === other[key as keyof T])
      );
    })
  );
}

function sameRuntimeBindings(a: RuntimeSyncPayload, b: RuntimeSyncPayload): boolean {
  const chords = a.terminalPassChords ?? [];
  const other = b.terminalPassChords ?? [];
  return (
    a.targetPaneId === b.targetPaneId &&
    a.targetSpaceId === b.targetSpaceId &&
    sameRows(a.menuItems, b.menuItems) &&
    sameRows(a.registeredBindings, b.registeredBindings) &&
    chords.length === other.length &&
    chords.every((key, index) => key === other[index])
  );
}

/**
 * Headless native bootstrap component mounted in `DesktopShell`:
 * - Generates NSH `keymap.bind(...)` registrations from `@sigo/commands` + `@sigo/keymap`
 * - Dynamically disposes old handles and re-binds on every preference change/import/reset
 * - Synchronizes native macOS `Menu.setApplicationMenu(...)` and `SigoShortcuts` state
 */
export function DesktopShortcutsBootstrap(props: DesktopShortcutsBootstrapProps) {
  let lastSync: RuntimeSyncPayload | undefined;
  let lastTerminalCommand = 0;

  const install = createInstallCommand();
  const installItem = SigoComputer.canInstallSigoCommand()
    ? { installCommand: () => void install() }
    : {};

  effect(() => {
    const pending = (props.terminalCommands?.().requests ?? []).filter(
      (request) => request.sequence > lastTerminalCommand,
    );
    const last = pending.at(-1);
    if (!last) return;
    lastTerminalCommand = last.sequence;
    SigoShortcuts.ackTerminalCommands(last.sequence);
    for (const request of pending) {
      const action = DESKTOP_COMMAND_IDS.find((id) => id === request.action);
      if (action) untracked(() => runDesktopCommand(action, props.layout?.(), props.scratch?.()));
    }
  });

  const preferences = computed(() => props.shortcuts().preferences);
  const effective = computed(() =>
    resolveDesktopBindings(parseDesktopKeyboardPreferences(preferences())),
  );
  const specs = computed(() => buildNshKeymapSpecs(effective()));

  const webContentVisible = computed(() => {
    const kind = props.webSurface?.().presentation.kind;
    return kind === "page" || kind === "peek";
  });

  const rightPanel = computed(() =>
    rightPanelInFront(
      props.webSurface?.(),
      props.layout?.(),
      props.sidebarChrome?.().filesRailOpen ?? false,
    ),
  );

  const recording = computed(() => props.shortcuts().diagnosticFocused);

  // Rebind only when preferences change. NSH reports a press by binding id and runs the handler
  // later, so rebinding on every layout update would drop the presses in between.
  effect(() => {
    const disposers: Array<() => void> = [];
    // A bound key never reaches the focused view, so nothing is bound while Settings records one.
    for (const spec of recording() ? [] : specs()) {
      const zoom = pageZoomForBinding(spec);
      try {
        const unbind = keymap.bind(
          spec.keystroke,
          () => {
            const currentShortcuts = props.shortcuts();
            if (currentShortcuts.diagnosticFocused) return;
            // The Web content covers the terminals, so its zoom replaces their font size.
            if (zoom && webContentVisible()) {
              zoomPage(zoom);
              return;
            }
            runDesktopCommand(spec.action, props.layout?.(), props.scratch?.());
          },
          { when: spec.when, repeat: spec.repeat, overFocused: spec.when === "always" },
        );
        disposers.push(unbind);
      } catch {
        // Guard against any unsupported or platform-reserved keystroke at runtime.
      }
    }
    return () => {
      for (const unbind of disposers) {
        unbind();
      }
    };
  });

  effect(() => {
    const snap = props.shortcuts();
    const layoutSnap = props.layout?.();
    const scratchSnap = props.scratch?.();
    const menuItems = buildDesktopMenuItems(effective(), {
      sidebarCollapsed: props.sidebarChrome?.().sidebarCollapsed ?? false,
      rightPanel: rightPanel(),
      paletteOpen: snap.paletteOpen,
      layout: layoutSnap,
      scratchFocused: Boolean(scratchSnap?.open && scratchOwnsFocus(scratchSnap.focusTarget)),
      explainerReady: readyExplainerOn(layoutSnap?.focusedPaneId ?? "") !== undefined,
      activeSpaceId: layoutSnap?.activeSpaceId ?? "",
      menuGeneration: snap.menuGeneration,
      ...(scratchSnap ? { scratch: scratchMenuStateFromSnapshot(scratchSnap) } : {}),
    });

    // Update native macOS application menu immediately.
    try {
      Menu.setApplicationMenu(
        buildApplicationMenuTree(
          menuItems,
          (action) => {
            runDesktopCommand(action, props.layout?.(), props.scratch?.());
          },
          { enabled: webContentVisible(), onZoom: zoomPage },
          {
            ...(props.updater && {
              updateItem: updateMenuItem(props.updater(), updateMenuActions),
            }),
            ...installItem,
          },
        ),
      );
    } catch {
      // Headless NSH test runner without a native menu bar ignores setApplicationMenu safely.
    }

    const syncPayload = {
      menuItems: [...menuItems],
      registeredBindings: [
        ...specs().map(toRegisteredBindingVm),
        ...buildTerminalEditBindings(effective()),
      ],
      terminalPassChords: [...buildTerminalPassKeystrokes(effective())],
      targetSpaceId: layoutSnap?.activeSpaceId ?? "",
      targetPaneId: layoutSnap?.focusedPaneId ?? "",
    };
    if (!lastSync || !sameRuntimeBindings(lastSync, syncPayload)) {
      lastSync = syncPayload;
      void SigoShortcuts.syncRuntimeBindings(syncPayload);
    }
  });

  return null;
}

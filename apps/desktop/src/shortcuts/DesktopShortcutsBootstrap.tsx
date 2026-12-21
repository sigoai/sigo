import type { DesktopCommandId } from "@sigo/keymap";
import { type Accessor, effect, keymap } from "nsh";
import { focusedWindow, Menu, type MenuItem } from "nsh/desktop";
import {
  type LayoutShellSnapshot,
  type NativeMenuItemVm,
  type ScratchSnapshot,
  type ShortcutsSnapshot,
  SigoLayout,
  SigoScratch,
  SigoShortcuts,
  SigoShell,
} from "sigo-native";

import { openSettings, SETTINGS_WINDOW_ID } from "../settings/index.ts";
import {
  scratchMenuStateFromSnapshot,
  scratchOwnsFocus,
} from "../workbench/scratch/scratch-sheet-model.ts";
import { routeTerminalCreationCommand } from "./desktop-command-routing.ts";
import {
  buildDesktopMenuItems,
  buildNshKeymapSpecs,
  buildTerminalPassKeystrokes,
  parseDesktopKeyboardPreferences,
  resolveDesktopBindings,
  toRegisteredBindingVm,
} from "./nsh-keymap.ts";

export interface DesktopShortcutsBootstrapProps {
  readonly shortcuts: Accessor<ShortcutsSnapshot>;
  readonly layout?: Accessor<LayoutShellSnapshot>;
  readonly scratch?: Accessor<ScratchSnapshot>;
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
  const focused = focusedWindow();
  if (focused?.id === SETTINGS_WINDOW_ID) {
    if (action === "close-pane" || action === "close-window") focused.close();
    else if (action === "settings") openSettings();
    else if (action === "keyboard-settings") openSettings("shortcuts");
    return;
  }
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
      openSettings("shortcuts");
      return;
    case "settings":
      openSettings();
      return;
    case "toggle-sidebar":
      void SigoLayout.dispatch(JSON.stringify({ type: "toggleSidebar" }));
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
    case "close-pane":
      void SigoLayout.dispatch(JSON.stringify({ type: "closePane", disposition: "keep" }));
      return;
    case "close-tab":
      void SigoLayout.dispatch(JSON.stringify({ type: "closeTab", disposition: "keep" }));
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
    case "copy-terminal-id":
      void SigoLayout.dispatch(JSON.stringify({ type: "copyTerminalId" }));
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
    default: {
      if (action === "select-last-tab" || action.startsWith("select-tab-")) {
        const tabs = layoutSnap?.tabs ?? [];
        const target =
          action === "select-last-tab"
            ? tabs.at(-1)
            : tabs[Number.parseInt(action.slice("select-tab-".length), 10) - 1];
        if (target) {
          void SigoLayout.dispatch(JSON.stringify({ type: "selectTab", tabId: target.id }));
        }
      }
    }
  }
}

function buildApplicationMenuTree(
  items: readonly NativeMenuItemVm[],
  onInvoke: (action: DesktopCommandId) => void,
): MenuItem[] {
  const byMenu = (section: string): MenuItem[] =>
    items
      .filter((item) => item.menu === section)
      .map((item) => ({
        label: item.displayLabel,
        disabled: !item.enabled,
        onSelect: () => {
          onInvoke(item.id as DesktopCommandId);
        },
      }));

  const navigationItems = byMenu("navigation");
  return [
    {
      label: "Sigo",
      submenu: [
        { role: "about" },
        { type: "separator" },
        ...byMenu("app"),
        { type: "separator" },
        { role: "hide" },
        { role: "hideOthers" },
        { role: "showAll" },
        { type: "separator" },
        { role: "quit" },
      ],
    },
    {
      label: "Edit",
      submenu: [
        { role: "undo" },
        { role: "redo" },
        { type: "separator" },
        { role: "cut" },
        { role: "copy" },
        { role: "paste" },
        { role: "selectAll" },
      ],
    },
    {
      label: "View",
      submenu: [...byMenu("view"), { type: "separator" }, { role: "toggleFullScreen" }],
    },
    {
      label: "Terminal",
      submenu: [
        ...byMenu("terminal"),
        { type: "separator" },
        { label: "Navigation", submenu: navigationItems },
      ],
    },
    {
      label: "Window",
      submenu: [{ role: "minimize" }, { role: "zoom" }, { role: "close" }],
    },
  ];
}

/**
 * Headless native bootstrap component mounted in `DesktopShell`:
 * - Generates NSH `keymap.bind(...)` registrations from `@sigo/commands` + `@sigo/keymap`
 * - Dynamically disposes old handles and re-binds on every preference change/import/reset
 * - Synchronizes native macOS `Menu.setApplicationMenu(...)` and `SigoShortcuts` state
 */
export function DesktopShortcutsBootstrap(props: DesktopShortcutsBootstrapProps) {
  let lastSyncKey = "";

  effect(() => {
    const snap = props.shortcuts();
    const layoutSnap = props.layout?.();
    const scratchSnap = props.scratch?.();
    const preferences = parseDesktopKeyboardPreferences(snap.preferencesJson);
    const effective = resolveDesktopBindings(preferences);
    const specs = buildNshKeymapSpecs(effective);
    const terminalPasses = buildTerminalPassKeystrokes(effective);
    const menuItems = buildDesktopMenuItems(effective, {
      sidebarCollapsed: layoutSnap?.sidebarCollapsed ?? false,
      paletteOpen: snap.paletteOpen,
      hasActiveSpace: Boolean(layoutSnap?.activeSpaceId),
      hasFocusedPane: Boolean(layoutSnap?.focusedPaneId),
      hasFocusedTerminal:
        layoutSnap?.panes.some(
          (pane) => pane.paneId === layoutSnap.focusedPaneId && pane.terminalId.length > 0,
        ) ?? false,
      activeSpaceId: layoutSnap?.activeSpaceId ?? "",
      menuGeneration: snap.menuGeneration,
      ...(scratchSnap ? { scratch: scratchMenuStateFromSnapshot(scratchSnap) } : {}),
    });

    // Register every effective shortcut via NSH `keymap.bind` with `repeat: false` and strict
    // editor-key `when: "notEditing"` safety; dispose all previous handles when effect re-runs.
    const disposers: Array<() => void> = [];
    for (const spec of specs) {
      try {
        const unbind = keymap.bind(
          spec.keystroke,
          () => {
            const currentShortcuts = props.shortcuts();
            if (currentShortcuts.diagnosticFocused) return;
            runDesktopCommand(spec.action, props.layout?.(), props.scratch?.());
          },
          { when: spec.when, repeat: false },
        );
        disposers.push(unbind);
      } catch {
        // Guard against any unsupported or platform-reserved keystroke at runtime.
      }
    }

    // Update native macOS application menu immediately.
    try {
      Menu.setApplicationMenu(
        buildApplicationMenuTree(menuItems, (action) => {
          runDesktopCommand(action, props.layout?.(), props.scratch?.());
        }),
      );
    } catch {
      // Headless NSH test runner without a native menu bar ignores setApplicationMenu safely.
    }

    const syncPayload = {
      menuItems,
      registeredBindings: specs.map(toRegisteredBindingVm),
      terminalPassChords: terminalPasses,
      targetSpaceId: layoutSnap?.activeSpaceId ?? "",
      targetPaneId: layoutSnap?.focusedPaneId ?? "",
    };
    const nextKey = JSON.stringify(syncPayload);
    if (nextKey !== lastSyncKey) {
      lastSyncKey = nextKey;
      void SigoShortcuts.syncRuntimeBindings(nextKey);
    }

    return () => {
      for (const unbind of disposers) {
        unbind();
      }
    };
  });

  return null;
}

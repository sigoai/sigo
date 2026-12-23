import { SHORTCUT_COMMAND_COPY, sidebarCommandTitle } from "@sigo/commands";
import { DESKTOP_COMMAND_IDS, TERMINAL_EDIT_SHORTCUTS, type DesktopCommandId } from "@sigo/keymap";
import type { LayoutShellSnapshot } from "sigo-native";

/**
 * Desktop title for the dialog-opening `new-terminal` Command. The trailing ellipsis follows the
 * macOS convention for commands that open a dialog before acting (`DeskNewTerminal`).
 */
export const NEW_TERMINAL_DIALOG_COMMAND_TITLE = "New terminal...";

/**
 * Catalog Commands the NSH workbench does not implement: names of splits, which the window no longer
 * shows (decision 0168). They have no key, menu item, palette row or Settings row.
 */
const UNSUPPORTED_DESKTOP_COMMANDS = ["rename-tab"] as const;
export type UnsupportedDesktopCommandId = (typeof UNSUPPORTED_DESKTOP_COMMANDS)[number];
export type NativeDesktopCommandId = Exclude<DesktopCommandId, UnsupportedDesktopCommandId>;

function isNativeDesktopCommand(action: DesktopCommandId): action is NativeDesktopCommandId {
  return !UNSUPPORTED_DESKTOP_COMMANDS.some((id) => id === action);
}

/** Every Command people can see, bind and run in the NSH app. */
export const NATIVE_DESKTOP_COMMAND_IDS: readonly NativeDesktopCommandId[] =
  DESKTOP_COMMAND_IDS.filter(isNativeDesktopCommand);

/** A shortcut whose key people can set: a Command, or a line-editing key of a focused terminal. */
export type DesktopShortcutId = NativeDesktopCommandId | (typeof TERMINAL_EDIT_SHORTCUTS)[number];

export const DESKTOP_SHORTCUT_IDS: readonly DesktopShortcutId[] = [
  ...NATIVE_DESKTOP_COMMAND_IDS,
  ...TERMINAL_EDIT_SHORTCUTS,
];

const FOCUS_DIRECTIONS = {
  "focus-pane-left": [-1, 0],
  "focus-pane-right": [1, 0],
  "focus-pane-up": [0, -1],
  "focus-pane-down": [0, 1],
} as const;

/** Whether some pane has its center on that side of the focused pane, as the layout client decides it. */
function hasPaneToward(layout: LayoutShellSnapshot, [dx, dy]: readonly [number, number]): boolean {
  const panes = layout.stagePanes ?? [];
  const focused = panes.find((pane) => pane.paneId === layout.focusedPaneId);
  // Without solved positions, or with only the zoomed pane on the stage, the layout client decides.
  if (!focused || layout.zoomedPaneId) return layout.panes.length > 1;
  const along = (pane: (typeof panes)[number]) =>
    dx * (pane.x + pane.width / 2) + dy * (pane.y + pane.height / 2);
  return panes.some((pane) => along(pane) > along(focused) + 1);
}

/** Whether `action` has something to act on now. A Command this cannot tell about counts as available. */
function hasTarget(action: NativeDesktopCommandId, layout: LayoutShellSnapshot): boolean {
  const tabs = layout.tabs.length;
  /** `Cmd+1` to `Cmd+9` count the terminals of the Space, not its splits. */
  const terminals = layout.tabs.reduce((sum, tab) => sum + tab.paneCount, 0);
  const inTerminal = layout.panes.some(
    (pane) => pane.paneId === layout.focusedPaneId && pane.terminalId.length > 0,
  );
  switch (action) {
    case "new-space":
      return layout.connected;
    case "new-tab":
    case "new-terminal":
    case "toggle-files":
      return layout.activeSpaceId.length > 0;
    case "split-right":
    case "split-down":
    case "split-left":
    case "split-up":
    case "rename-pane":
    case "insert-file":
    case "redraw-terminal":
    case "scroll-page-up":
    case "scroll-page-down":
    case "scroll-top":
    case "scroll-bottom":
      return inTerminal;
    case "terminal-search":
    case "copy-terminal-id":
      return layout.peek.open || inTerminal;
    case "close-pane":
      return layout.focusedPaneId.length > 0;
    case "close-tab":
      return layout.activeTabId.length > 0;
    case "reopen-closed":
      return layout.closedHistoryLen > 0;
    case "previous-tab":
    case "next-tab":
      return tabs > 1;
    case "select-last-tab":
      return terminals > 0;
    case "select-tab-1":
    case "select-tab-2":
    case "select-tab-3":
    case "select-tab-4":
    case "select-tab-5":
    case "select-tab-6":
    case "select-tab-7":
    case "select-tab-8":
      return terminals >= Number.parseInt(action.slice("select-tab-".length), 10);
    case "previous-pane":
    case "next-pane":
    case "toggle-pane-zoom":
      return layout.panes.length > 1;
    case "resize-split":
      return layout.panes.length > 1 && !layout.zoomedPaneId;
    case "focus-pane-left":
    case "focus-pane-right":
    case "focus-pane-up":
    case "focus-pane-down":
      return hasPaneToward(layout, FOCUS_DIRECTIONS[action]);
    default:
      return true;
  }
}

/**
 * Why `action` cannot run now, in the words of the Command catalog, or `null` when it can.
 * `explainerReady` says that the focused terminal has a ready Explainer.
 */
export function desktopCommandUnavailableReason(
  action: NativeDesktopCommandId,
  layout: LayoutShellSnapshot | undefined,
  explainerReady = false,
): string | null {
  if (action === "open-ready-explainer") {
    return explainerReady ? null : SHORTCUT_COMMAND_COPY[action][2];
  }
  if (!layout || hasTarget(action, layout)) return null;
  return SHORTCUT_COMMAND_COPY[action][2];
}

/** How a terminal-creation Desktop Command is executed against native controllers. */
export type TerminalCreationRoute =
  | { readonly kind: "open-dialog"; readonly targetSpaceId: string }
  | { readonly kind: "create-tab" }
  | { readonly kind: "unavailable" }
  | { readonly kind: "not-terminal-creation" };

/**
 * Routes terminal-creation Commands:
 * - `new-tab` (`Cmd+T`) keeps the direct `createTab` behavior for parity.
 * - `new-terminal` (application menu and Command palette `New terminal...`) opens the
 *   `DeskNewTerminal` dialog for the active Space, and is unavailable without one.
 */
export function routeTerminalCreationCommand(
  action: DesktopCommandId,
  activeSpaceId: string,
): TerminalCreationRoute {
  if (action === "new-tab") return { kind: "create-tab" };
  if (action !== "new-terminal") return { kind: "not-terminal-creation" };
  if (!activeSpaceId) return { kind: "unavailable" };
  return { kind: "open-dialog", targetSpaceId: activeSpaceId };
}

/** Desktop presentation title for a Command in the native menu and Command palette. */
export function desktopCommandTitle(action: DesktopCommandId, sidebarCollapsed: boolean): string {
  if (action === "toggle-sidebar") return sidebarCommandTitle(sidebarCollapsed);
  if (action === "new-terminal") return NEW_TERMINAL_DIALOG_COMMAND_TITLE;
  return SHORTCUT_COMMAND_COPY[action][0];
}

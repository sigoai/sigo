import { rightPanelCommandTitle, SHORTCUT_COMMAND_COPY, sidebarCommandTitle } from "@sigo/commands";
import { DESKTOP_COMMAND_IDS, TERMINAL_EDIT_SHORTCUTS, type DesktopCommandId } from "@sigo/keymap";
import type { LayoutShellSnapshot } from "sigo-native";

import type { RightPanelInFront } from "./right-panel.ts";

/**
 * Desktop title for the dialog-opening `new-terminal` Command. The trailing ellipsis follows the
 * macOS convention for commands that open a dialog before acting (`DeskNewTerminal`).
 */
export const NEW_TERMINAL_DIALOG_COMMAND_TITLE = "New terminal…";

/** A shortcut whose key people can set: a Command, or a line-editing key of a focused terminal. */
export type DesktopShortcutId = DesktopCommandId | (typeof TERMINAL_EDIT_SHORTCUTS)[number];

export const DESKTOP_SHORTCUT_IDS: readonly DesktopShortcutId[] = [
  ...DESKTOP_COMMAND_IDS,
  ...TERMINAL_EDIT_SHORTCUTS,
];

const FOCUS_DIRECTIONS = {
  "focus-pane-left": "left",
  "focus-pane-right": "right",
  "focus-pane-up": "up",
  "focus-pane-down": "down",
} as const;

/** What the words and the availability of the Commands depend on. */
export interface DesktopCommandContext {
  readonly layout: LayoutShellSnapshot | undefined;
  readonly sidebarCollapsed: boolean;
  readonly rightPanel: RightPanelInFront;
  /** The focused terminal has a ready Explainer. */
  readonly explainerReady?: boolean;
  /** The Web page in front has a Task list. */
  readonly taskListInFront?: boolean;
}

/** Whether `action` has something to act on now. A Command this cannot tell about counts as available. */
function hasTarget(action: DesktopCommandId, layout: LayoutShellSnapshot): boolean {
  const tabs = layout.tabs.length;
  const inTerminal = layout.panes.some(
    (pane) => pane.paneId === layout.focusedPaneId && pane.terminalId.length > 0,
  );
  switch (action) {
    case "new-space":
      return layout.connected;
    case "new-tab":
    case "new-terminal":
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
    case "show-all-panes":
      return layout.tabs.length > 0;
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
      return tabs > 0;
    case "select-tab-1":
    case "select-tab-2":
    case "select-tab-3":
    case "select-tab-4":
    case "select-tab-5":
    case "select-tab-6":
    case "select-tab-7":
    case "select-tab-8":
      return tabs >= Number.parseInt(action.slice("select-tab-".length), 10);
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
      return layout.focusDirections.includes(FOCUS_DIRECTIONS[action]);
    default:
      return true;
  }
}

function canRun(
  action: DesktopCommandId,
  { layout, rightPanel, explainerReady, taskListInFront }: DesktopCommandContext,
): boolean {
  if (action === "open-ready-explainer") return explainerReady === true;
  if (action === "find-in-view") return taskListInFront === true;
  if (action === "toggle-right-panel") return rightPanel.surface !== "none";
  if (action === "toggle-files") return rightPanel.surface === "files";
  return !layout || hasTarget(action, layout);
}

/** Why `action` cannot run now, in the words of the Command catalog, or `null` when it can. */
export function desktopCommandUnavailableReason(
  action: DesktopCommandId,
  context: DesktopCommandContext,
): string | null {
  return canRun(action, context) ? null : SHORTCUT_COMMAND_COPY[action][2];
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
 * - `new-terminal` (application menu and Command palette `New terminal…`) opens the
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
export function desktopCommandTitle(
  action: DesktopCommandId,
  { sidebarCollapsed, rightPanel }: DesktopCommandContext,
): string {
  if (action === "toggle-sidebar") return sidebarCommandTitle(sidebarCollapsed);
  if (action === "toggle-right-panel") {
    return rightPanelCommandTitle(rightPanel.surface, rightPanel.open);
  }
  if (action === "new-terminal") return NEW_TERMINAL_DIALOG_COMMAND_TITLE;
  return SHORTCUT_COMMAND_COPY[action][0];
}

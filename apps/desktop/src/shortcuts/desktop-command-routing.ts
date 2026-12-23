import { SHORTCUT_COMMAND_COPY, sidebarCommandTitle } from "@sigo/commands";
import type { DesktopCommandId } from "@sigo/keymap";

/**
 * Desktop title for the dialog-opening `new-terminal` Command. The trailing ellipsis follows the
 * macOS convention for commands that open a dialog before acting (`DeskNewTerminal`).
 */
export const NEW_TERMINAL_DIALOG_COMMAND_TITLE = "New terminal...";

/**
 * Catalog Commands the NSH workbench does not implement yet. They get no key and a disabled menu
 * and palette row, so a press never disappears silently.
 */
const UNSUPPORTED_DESKTOP_COMMANDS = [
  "open-ready-explainer",
  "move-tab",
  "rename-tab",
  "resize-split",
] as const;
export type UnsupportedDesktopCommandId = (typeof UNSUPPORTED_DESKTOP_COMMANDS)[number];

export function isUnsupportedDesktopCommand(
  action: DesktopCommandId,
): action is UnsupportedDesktopCommandId {
  return UNSUPPORTED_DESKTOP_COMMANDS.some((id) => id === action);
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

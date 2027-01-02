import {
  DESKTOP_DEFAULTS,
  isNavigationShortcut,
  type DesktopCommandId,
  type ShortcutId,
  type ShortcutScope,
} from "@sigo/keymap";
import type { DesktopMenu } from "@sigo/keymap/desktop-contract";

// Presentation of the shortcut-backed Workbench Commands (ADR-0065): titles, targets, conditions, binding scope labels,
// and native menu placement. It moved out of `@sigo/keymap` (SIGO-737), which now only binds keys to Command ids, and
// lives in this React-free package so every client presents a Command the same way.

const BINDING_SCOPE_LABELS: Readonly<Record<ShortcutScope, string>> = {
  workbench: "Workbench",
  space: "Space",
  tab: "Tab",
  pane: "Pane",
  terminal: "Terminal input",
  search: "Terminal search",
  "pane-entry": "Terminal output",
};

/** Title, what the Command acts on, and when it applies, keyed by Command id (equal to the legacy `ShortcutId`). */
export const SHORTCUT_COMMAND_COPY: Readonly<
  Record<ShortcutId, readonly [title: string, target: string, condition: string]>
> = {
  "new-space": ["New Space", "Current computer", "Requires an available core"],
  "new-tab": ["New tab", "Current Space", "Requires an available Space"],
  "new-terminal": ["New terminal", "Current Space", "Requires an available Space"],
  "split-right": ["Split right", "Current pane", "Requires an editable terminal pane"],
  "split-down": ["Split down", "Current pane", "Requires an editable terminal pane"],
  "split-left": ["Split left", "Current pane", "Requires an editable terminal pane"],
  "split-up": ["Split up", "Current pane", "Requires an editable terminal pane"],
  "close-pane": ["Close pane", "Current pane", "Requires an editable terminal pane"],
  "close-tab": ["Close tab", "Current tab", "Requires an editable tab"],
  "close-window": ["Close window", "Current window", "Requires the desktop app"],
  "reopen-closed": ["Reopen closed pane or tab", "Current window", "Nothing closed to reopen"],
  "end-terminal": [
    "End terminal",
    "Current terminal",
    "Requires an editable terminal; asks first unless its shell is idle",
  ],
  "previous-tab": ["Previous tab", "Current Space", "Requires another tab to switch to"],
  "next-tab": ["Next tab", "Current Space", "Requires another tab to switch to"],
  "select-tab-1": ["Select tab 1", "Current Space", "Requires a tab at this position"],
  "select-tab-2": ["Select tab 2", "Current Space", "Requires a tab at this position"],
  "select-tab-3": ["Select tab 3", "Current Space", "Requires a tab at this position"],
  "select-tab-4": ["Select tab 4", "Current Space", "Requires a tab at this position"],
  "select-tab-5": ["Select tab 5", "Current Space", "Requires a tab at this position"],
  "select-tab-6": ["Select tab 6", "Current Space", "Requires a tab at this position"],
  "select-tab-7": ["Select tab 7", "Current Space", "Requires a tab at this position"],
  "select-tab-8": ["Select tab 8", "Current Space", "Requires a tab at this position"],
  "select-last-tab": ["Select last tab", "Current Space", "Requires at least one tab"],
  "previous-pane": ["Previous pane", "Current tab", "Requires another pane to switch to"],
  "next-pane": ["Next pane", "Current tab", "Requires another pane to switch to"],
  "focus-pane-left": ["Focus pane left", "Current tab", "Requires a pane to the left"],
  "focus-pane-right": ["Focus pane right", "Current tab", "Requires a pane to the right"],
  "focus-pane-up": ["Focus pane up", "Current tab", "Requires a pane above"],
  "focus-pane-down": ["Focus pane down", "Current tab", "Requires a pane below"],
  "toggle-pane-zoom": ["Only this one", "Current pane", "Requires a split pane"],
  "resize-split": ["Resize pane", "Current pane", "Requires a resizable split"],
  "rename-tab": ["Rename tab", "Current tab", "Requires an editable tab"],
  "open-ready-explainer": [
    "Open ready Explainer",
    "Current terminal",
    "Requires a ready Explainer",
  ],
  "terminal-search": ["Search terminal", "Current terminal", "Requires searchable terminal output"],
  "find-in-view": ["Find in view", "Current Task list", "Requires an open Task list"],
  "redraw-terminal": ["Redraw terminal", "Current terminal", "Requires input control"],
  "rename-pane": ["Rename pane", "Current pane", "Requires an editable terminal pane"],
  "insert-file": ["Insert file…", "Current terminal", "Requires an editable terminal pane"],
  "copy-terminal-id": [
    "Copy terminal ID",
    "Current terminal",
    "No focused terminal pane or open Peek",
  ],
  "search-next": ["Next match", "Current terminal", "Requires terminal search open with matches"],
  "search-previous": [
    "Previous match",
    "Current terminal",
    "Requires terminal search open with matches",
  ],
  "command-palette": ["Command palette", "Current workbench", "Requires an open workbench"],
  "search-commands": ["Search Commands", "Current workbench", "Requires an open workbench"],
  "search-spaces": ["Search Spaces", "Current workbench", "Requires an open workbench"],
  settings: ["Settings", "Current client", "Requires an open workbench"],
  "keyboard-settings": ["Keyboard shortcuts", "Current client", "Requires an open workbench"],
  "toggle-sidebar": ["Collapse sidebar", "Current workbench", "Requires a sidebar"],
  "toggle-right-panel": [
    "Toggle right panel",
    "Current workbench",
    "Requires a view with a right panel",
  ],
  "toggle-files": ["Files", "Current Space", "Requires an active Space"],
  "show-changes": ["Show changes", "Current Space", "Requires a folder with changes to show"],
  "show-all-panes": ["Show All Panes", "Current Space", "Requires a Space with a pane"],
  "toggle-scratch": ["Toggle Scratch", "Current workbench", "Requires an open workbench"],
  "open-scratch-as-pane": ["Open Scratch as pane", "Current Space", "Requires an open Scratch"],
  "next-attention": ["Next needing you", "All computers", "Requires an agent that needs you"],
  copy: ["Copy terminal selection", "Current terminal", "Requires a selection"],
  paste: ["Paste", "Current terminal", "Requires terminal input and clipboard access"],
  "font-increase": [
    "Increase terminal font size",
    "Current pane",
    "Requires an adjustable font size",
  ],
  "font-decrease": [
    "Decrease terminal font size",
    "Current pane",
    "Requires an adjustable font size",
  ],
  "font-reset": ["Reset terminal font size", "Current pane", "Requires a custom pane font size"],
  "scroll-page-up": ["Page up", "Current terminal", "Requires scrollback history"],
  "scroll-page-down": ["Page down", "Current terminal", "Requires scrollback history"],
  "scroll-top": ["Scroll to top", "Current terminal", "Requires scrollback history"],
  "scroll-bottom": ["Scroll to bottom", "Current terminal", "Requires scrollback history"],
  "word-left": [
    "Move back one word",
    "Current terminal",
    "Sends editing input in legacy keyboard mode",
  ],
  "word-right": [
    "Move forward one word",
    "Current terminal",
    "Sends editing input in legacy keyboard mode",
  ],
  "delete-word": [
    "Delete previous word",
    "Current terminal",
    "Sends editing input in legacy keyboard mode",
  ],
  "line-start": [
    "Move to start of line",
    "Current terminal",
    "Sends editing input in legacy keyboard mode",
  ],
  "line-end": [
    "Move to end of line",
    "Current terminal",
    "Sends editing input in legacy keyboard mode",
  ],
  "delete-line": [
    "Delete to start of line",
    "Current terminal",
    "Sends editing input in legacy keyboard mode",
  ],
  "leave-terminal-input": [
    "Return to terminal output",
    "Current terminal",
    "Requires focus in terminal input",
  ],
  "enter-terminal-input": [
    "Enter terminal input",
    "Current terminal",
    "Requires an available terminal and exit key",
  ],
};

/** Label of the default binding scope (where the key works), shown beside the Command in settings and the palette. */
export function bindingScopeLabel(id: ShortcutId): string {
  return BINDING_SCOPE_LABELS[DESKTOP_DEFAULTS[id][0]];
}

export type ActiveRightRailProfile = "files" | "bot-home";
export type RightRailProfile = ActiveRightRailProfile | "none";
export type RightPanelSurface = RightRailProfile;

/** State-dependent title of the `toggle-sidebar` Command. */
export function sidebarCommandTitle(collapsed: boolean): string {
  return collapsed ? "Expand sidebar" : "Collapse sidebar";
}

/** State-dependent title of the `toggle-right-panel` Command. */
export function rightPanelCommandTitle(surface: RightPanelSurface, open: boolean): string {
  if (surface === "files") return open ? "Hide files" : "Show files";
  if (surface === "bot-home") return open ? "Hide Bot home" : "Show Bot home";
  return SHORTCUT_COMMAND_COPY["toggle-right-panel"][0];
}

const VIEW_MENU = new Set<ShortcutId>([
  "command-palette",
  "search-commands",
  "search-spaces",
  "toggle-sidebar",
  "toggle-right-panel",
  "toggle-files",
  "show-all-panes",
  "toggle-scratch",
  "find-in-view",
]);

/** Native menu placement of a Desktop Command: Sigo app menu, View, Terminal, or Terminal > Navigation. */
export function desktopMenuOf(id: DesktopCommandId): DesktopMenu {
  if (id === "settings" || id === "keyboard-settings") return "app";
  if (VIEW_MENU.has(id)) return "view";
  return isNavigationShortcut(id) ? "navigation" : "terminal";
}

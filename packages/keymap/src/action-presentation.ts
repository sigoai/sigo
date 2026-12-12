import { DESKTOP_DEFAULTS, type ShortcutId, type ShortcutScope } from "./desktop-defaults.ts";

const SHORTCUT_SCOPE_LABELS: Record<ShortcutScope, string> = {
  workbench: "Workbench",
  space: "Space",
  tab: "Tab",
  pane: "Pane",
  terminal: "Terminal input",
  search: "Terminal search",
  "pane-entry": "Terminal output",
};

/** Scope definitions come from the default catalog; copy is shared by menus, palette, and settings. */
export const SHORTCUT_ACTIONS: Readonly<
  Record<ShortcutId, readonly [label: string, target: string, condition: string]>
> = {
  "new-space": ["New Space", "Current computer", "Requires an available core"],
  "new-tab": ["New tab", "Current Space", "Requires an available Space"],
  "new-terminal": ["New terminal", "Current Space", "Requires an available Space"],
  "split-right": ["Split right", "Current pane", "Requires an editable terminal pane"],
  "split-down": ["Split down", "Current pane", "Requires an editable terminal pane"],
  "close-pane": ["Close pane (keep running)", "Current pane", "Requires an editable terminal pane"],
  "close-tab": ["Close tab (keep running)", "Current tab", "Requires an editable tab"],
  "end-terminal": [
    "End terminal",
    "Current terminal",
    "Requires an editable terminal; asks before ending",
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
  "toggle-pane-zoom": ["Zoom pane or restore split", "Current pane", "Requires a split pane"],
  "move-tab": ["Move tab", "Current tab", "Requires a movable tab"],
  "resize-split": ["Resize pane", "Current pane", "Requires a resizable split"],
  "rename-tab": ["Rename tab", "Current tab", "Requires an editable tab"],
  "terminal-search": ["Search terminal", "Current terminal", "Requires searchable terminal output"],
  "redraw-terminal": ["Redraw terminal", "Current terminal", "Requires input control"],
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
  "toggle-files": ["Files", "Current workbench", "Requires an open workbench"],
  "toggle-scratch": ["Toggle Scratch", "Current workbench", "Requires an open workbench"],
  "next-attention": ["Next needing you", "Current Inbox", "Requires another terminal in Needs you"],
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

export function shortcutScopeLabel(id: ShortcutId): string {
  return SHORTCUT_SCOPE_LABELS[DESKTOP_DEFAULTS[id][0]];
}

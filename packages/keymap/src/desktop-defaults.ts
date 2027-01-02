export type DesktopPlatform = "macos" | "windows" | "linux";
export type ShortcutScope =
  | "workbench"
  | "space"
  | "tab"
  | "pane"
  | "terminal"
  | "search"
  | "pane-entry";

/** Page-level zoom chords handled by the desktop host outside terminal viewport focus. */
export function desktopPageZoomAction(
  key: TerminalFocusKey,
  apple: boolean,
): DesktopPageZoom | undefined {
  if (key.altKey || key.metaKey !== apple || key.ctrlKey === apple) return;
  if (key.key === "+") return "in";
  if (key.shiftKey) return;
  if (key.key === "=") return "in";
  if (key.key === "-") return "out";
  if (key.key === "0") return "reset";
}

type PlatformDefaults = readonly [
  scope: ShortcutScope,
  macos: string,
  windows: string,
  linux: string,
];

// Each column is declared independently. Commas separate chords for the same action; an empty column means no default binding.
export const DESKTOP_DEFAULTS = {
  "new-space": ["workbench", "Meta+n", "Ctrl+Shift+n", "Ctrl+Shift+n"],
  "new-tab": ["space", "Meta+t", "Ctrl+Shift+t", "Ctrl+Shift+t"],
  "new-terminal": ["space", "", "", ""],
  "split-right": ["tab", "Meta+d", "Ctrl+Shift+o", "Ctrl+Shift+o"],
  "split-down": ["tab", "Meta+Shift+d", "Ctrl+Shift+e", "Ctrl+Shift+e"],
  "split-left": ["tab", "", "", ""],
  "split-up": ["tab", "", "", ""],
  "close-pane": ["pane", "Meta+w", "Ctrl+Shift+w", "Ctrl+Shift+w"],
  "close-tab": ["tab", "Meta+Alt+w", "", ""],
  "close-window": ["workbench", "Meta+Shift+w", "", ""],
  "reopen-closed": ["workbench", "Meta+Shift+t", "Ctrl+Shift+z", "Ctrl+Shift+z"],
  "end-terminal": ["pane", "", "", ""],
  "rename-pane": ["pane", "", "", ""],
  "insert-file": ["pane", "Meta+Shift+o", "", ""],
  "copy-terminal-id": ["pane", "Meta+.", "Ctrl+Shift+.", "Ctrl+Shift+."],
  "previous-tab": [
    "space",
    "Meta+Shift+[,Ctrl+Shift+Tab",
    "Ctrl+Shift+Tab",
    "Ctrl+PageUp,Ctrl+Shift+Tab",
  ],
  "next-tab": ["space", "Meta+Shift+],Ctrl+Tab", "Ctrl+Tab", "Ctrl+PageDown,Ctrl+Tab"],
  "select-tab-1": ["space", "Meta+1", "Ctrl+Shift+1", "Alt+1"],
  "select-tab-2": ["space", "Meta+2", "Ctrl+Shift+2", "Alt+2"],
  "select-tab-3": ["space", "Meta+3", "Ctrl+Shift+3", "Alt+3"],
  "select-tab-4": ["space", "Meta+4", "Ctrl+Shift+4", "Alt+4"],
  "select-tab-5": ["space", "Meta+5", "Ctrl+Shift+5", "Alt+5"],
  "select-tab-6": ["space", "Meta+6", "Ctrl+Shift+6", "Alt+6"],
  "select-tab-7": ["space", "Meta+7", "Ctrl+Shift+7", "Alt+7"],
  "select-tab-8": ["space", "Meta+8", "Ctrl+Shift+8", "Alt+8"],
  "select-last-tab": ["space", "Meta+9", "Ctrl+Shift+9", "Alt+9"],
  "previous-pane": ["tab", "Meta+[", "", ""],
  "next-pane": ["tab", "Meta+]", "", ""],
  "focus-pane-left": ["tab", "Meta+Alt+ArrowLeft", "Alt+ArrowLeft", "Ctrl+Shift+ArrowLeft"],
  "focus-pane-right": ["tab", "Meta+Alt+ArrowRight", "Alt+ArrowRight", "Ctrl+Shift+ArrowRight"],
  "focus-pane-up": ["tab", "Meta+Alt+ArrowUp", "Alt+ArrowUp", "Ctrl+Shift+ArrowUp"],
  "focus-pane-down": ["tab", "Meta+Alt+ArrowDown", "Alt+ArrowDown", "Ctrl+Shift+ArrowDown"],
  "toggle-pane-zoom": ["pane", "Meta+Shift+Enter", "Ctrl+Shift+Enter", "Ctrl+Shift+Enter"],
  "resize-split": ["pane", "", "", ""],
  "rename-tab": ["tab", "", "", ""],
  "open-ready-explainer": ["terminal", "Meta+Shift+x", "Ctrl+Shift+x", "Ctrl+Shift+x"],
  "terminal-search": ["terminal", "Meta+f", "Ctrl+Shift+f", "Ctrl+Shift+f"],
  // The same key as terminal-search on macOS: it finds in what has the focus (decision 0281).
  "find-in-view": ["workbench", "Meta+f", "Ctrl+f", "Ctrl+f"],
  "redraw-terminal": ["pane", "Meta+r", "Ctrl+Shift+r", "Ctrl+Shift+r"],
  "search-next": ["search", "Enter,Meta+g", "Enter", "Enter"],
  "search-previous": ["search", "Shift+Enter,Meta+Shift+g", "Shift+Enter", "Shift+Enter"],
  // Root search (ADR-0065): Cmd+K on macOS, Ctrl+Shift+K on Windows and Linux. Terminal clear stays off Cmd+K.
  "command-palette": ["workbench", "Meta+k", "Ctrl+Shift+k", "Ctrl+Shift+k"],
  // Commands Scope (ADR-0065).
  "search-commands": ["workbench", "Meta+Shift+p", "Ctrl+Shift+p", "Ctrl+Shift+p"],
  // Spaces Scope and quick switch (ADR-0065): Cmd+P on macOS only; no free Ctrl+Shift chord on Windows and Linux.
  "search-spaces": ["workbench", "Meta+p", "", ""],
  settings: ["workbench", "Meta+Comma", "Ctrl+Comma", ""],
  "keyboard-settings": ["workbench", "", "", ""],
  "toggle-sidebar": ["workbench", "Meta+b", "Ctrl+Shift+b", "Ctrl+Shift+b"],
  "toggle-right-panel": ["workbench", "Meta+Alt+b", "Ctrl+Alt+b", "Ctrl+Alt+b"],
  "toggle-files": ["workbench", "Meta+Shift+e", "", ""],
  "show-changes": ["workbench", "", "", ""],
  // Command pressed twice opens it (decision 0266), which no chord can say, so it has no key here.
  "show-all-panes": ["workbench", "", "", ""],
  "toggle-scratch": ["workbench", "Meta+j", "Ctrl+`", "Ctrl+`"],
  // Desktop handles Cmd+Enter in the Scratch sheet itself; this row names the action for the Web.
  "open-scratch-as-pane": ["workbench", "", "", ""],
  // Cmd+J belongs to toggle-scratch. The desktop app is macOS only, so other platforms get no chord.
  "next-attention": ["workbench", "Meta+Shift+j", "", ""],
  copy: ["terminal", "Meta+c", "Ctrl+Shift+c", "Ctrl+Shift+c"],
  paste: ["terminal", "Meta+v", "Ctrl+Shift+v", "Ctrl+Shift+v"],
  "font-increase": [
    "terminal",
    "Meta+Plus,Meta+Shift+Plus,Meta+NumpadAdd,Meta+Equal",
    "Ctrl+Shift+Plus,Ctrl+Shift+NumpadAdd,Ctrl+Shift+Equal",
    "Ctrl+Shift+Plus,Ctrl+Shift+NumpadAdd,Ctrl+Shift+Equal",
  ],
  "font-decrease": [
    "terminal",
    "Meta+Minus,Meta+NumpadSubtract",
    "Ctrl+Shift+Minus,Ctrl+Shift+NumpadSubtract",
    "Ctrl+Shift+Minus,Ctrl+Shift+NumpadSubtract",
  ],
  "font-reset": [
    "terminal",
    "Meta+0,Meta+Numpad0",
    "Ctrl+Shift+0,Ctrl+Shift+Numpad0",
    "Ctrl+Shift+0,Ctrl+Shift+Numpad0",
  ],
  "scroll-page-up": ["terminal", "Meta+PageUp", "Ctrl+Shift+PageUp", "Shift+PageUp"],
  "scroll-page-down": ["terminal", "Meta+PageDown", "Ctrl+Shift+PageDown", "Shift+PageDown"],
  "scroll-top": ["terminal", "Meta+Home", "Ctrl+Shift+Home", "Shift+Home"],
  "scroll-bottom": ["terminal", "Meta+End", "Ctrl+Shift+End", "Shift+End"],
  "word-left": ["terminal", "Alt+ArrowLeft", "", ""],
  "word-right": ["terminal", "Alt+ArrowRight", "", ""],
  "delete-word": ["terminal", "Alt+Backspace", "", ""],
  "line-start": ["terminal", "Meta+ArrowLeft", "", ""],
  "line-end": ["terminal", "Meta+ArrowRight", "", ""],
  "delete-line": ["terminal", "Meta+Backspace", "", ""],
  "leave-terminal-input": ["terminal", "Shift+Escape", "Shift+Escape", "Shift+Escape"],
  "enter-terminal-input": ["pane-entry", "Enter", "Enter", "Enter"],
} as const;

export type ShortcutId = keyof typeof DESKTOP_DEFAULTS;

/** Shortcuts that open the Command palette (at the root or in a Scope); they keep working while it has focus. */
export function isPaletteEntry(id: ShortcutId): boolean {
  return id === "command-palette" || id === "search-commands" || id === "search-spaces";
}

/** Both find with one key. The first of them that can run takes it. */
export const FIND_SHORTCUTS: readonly ShortcutId[] = ["terminal-search", "find-in-view"];

/** What has the focus tells these apart, so one key for them is no conflict. */
export function mayShareKey(actions: readonly ShortcutId[]): boolean {
  return actions.length > 1 && actions.every((action) => FIND_SHORTCUTS.includes(action));
}

/** Commands that a terminal with the focus keeps their keys from. */
export function isOutsideTerminals(id: ShortcutId): boolean {
  return id === "find-in-view";
}

/** Commands whose key also works in a text field, as the find of a browser does. */
export function worksInTextFields(id: ShortcutId): boolean {
  return isPaletteEntry(id) || id === "find-in-view";
}

export const TERMINAL_EDIT_SHORTCUTS = [
  "word-left",
  "word-right",
  "delete-word",
  "line-start",
  "line-end",
  "delete-line",
] as const;

const terminalEditShortcuts = new Set<ShortcutId>(TERMINAL_EDIT_SHORTCUTS);

export function isTerminalEditShortcut(
  id: ShortcutId,
): id is (typeof TERMINAL_EDIT_SHORTCUTS)[number] {
  return terminalEditShortcuts.has(id);
}

export const TAB_NAVIGATION_ACTIONS = [
  "previous-tab",
  "next-tab",
  "select-tab-1",
  "select-tab-2",
  "select-tab-3",
  "select-tab-4",
  "select-tab-5",
  "select-tab-6",
  "select-tab-7",
  "select-tab-8",
  "select-last-tab",
] as const;

export const PANE_NAVIGATION_ACTIONS = [
  "previous-pane",
  "next-pane",
  "focus-pane-left",
  "focus-pane-right",
  "focus-pane-up",
  "focus-pane-down",
] as const;

const navigationActions = new Set<ShortcutId>([
  ...TAB_NAVIGATION_ACTIONS,
  ...PANE_NAVIGATION_ACTIONS,
  "next-attention",
]);

export function isNavigationShortcut(id: ShortcutId): boolean {
  return navigationActions.has(id);
}

export const TERMINAL_VIEW_SHORTCUTS = [
  "font-increase",
  "font-decrease",
  "font-reset",
  "scroll-page-up",
  "scroll-page-down",
  "scroll-top",
  "scroll-bottom",
] as const;

const terminalViewActions = new Set<ShortcutId>(TERMINAL_VIEW_SHORTCUTS);

export function isTerminalFontShortcut(id: ShortcutId): boolean {
  return terminalViewActions.has(id) && id.startsWith("font-");
}

export function isTerminalViewShortcut(id: ShortcutId): boolean {
  return terminalViewActions.has(id);
}

export function isShortcutId(value: unknown): value is ShortcutId {
  return typeof value === "string" && Object.hasOwn(DESKTOP_DEFAULTS, value);
}

export function desktopDefaultChords(id: ShortcutId, platform: DesktopPlatform): readonly string[] {
  const [, macos, windows, linux]: PlatformDefaults = DESKTOP_DEFAULTS[id];
  const keys = { macos, windows, linux }[platform];
  return keys ? keys.split(",") : [];
}
import type { DesktopPageZoom } from "./desktop-contract.ts";
import type { TerminalFocusKey } from "./terminal-focus.ts";

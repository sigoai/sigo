import { expect, test } from "vitest";

import {
  DESKTOP_DEFAULTS,
  DESKTOP_COMMAND_IDS,
  desktopShortcutBindings,
  desktopShortcutLabel,
  keyboardLayoutUnconfirmed,
  shortcutChordLabel,
  shortcutTriggerLabel,
} from "./index.ts";

test("桌面三平台逐项声明父规格的默认组合、别名与作用域", () => {
  expect(DESKTOP_DEFAULTS).toEqual({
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
    "find-in-view": ["workbench", "Meta+f", "Ctrl+f", "Ctrl+f"],
    "redraw-terminal": ["pane", "Meta+r", "Ctrl+Shift+r", "Ctrl+Shift+r"],
    "search-next": ["search", "Enter,Meta+g", "Enter", "Enter"],
    "search-previous": ["search", "Shift+Enter,Meta+Shift+g", "Shift+Enter", "Shift+Enter"],
    "command-palette": ["workbench", "Meta+k", "Ctrl+Shift+k", "Ctrl+Shift+k"],
    "search-commands": ["workbench", "Meta+Shift+p", "Ctrl+Shift+p", "Ctrl+Shift+p"],
    "search-spaces": ["workbench", "Meta+p", "", ""],
    settings: ["workbench", "Meta+Comma", "Ctrl+Comma", ""],
    "keyboard-settings": ["workbench", "", "", ""],
    "toggle-sidebar": ["workbench", "Meta+b", "Ctrl+Shift+b", "Ctrl+Shift+b"],
    "toggle-right-panel": ["workbench", "Meta+Alt+b", "Ctrl+Alt+b", "Ctrl+Alt+b"],
    "toggle-files": ["workbench", "Meta+Shift+e", "", ""],
    "show-changes": ["workbench", "", "", ""],
    "show-all-panes": ["workbench", "", "", ""],
    "toggle-scratch": ["workbench", "Meta+j", "Ctrl+`", "Ctrl+`"],
    "open-scratch-as-pane": ["workbench", "", "", ""],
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
  });
});

test("有效键名区分平台、别名、无绑定和布局无法确认", () => {
  expect(desktopShortcutBindings("previous-tab", "linux", true)).toEqual([
    "Ctrl+PageUp",
    "Ctrl+Shift+Tab",
  ]);
  expect(desktopShortcutBindings("command-palette", "windows", true)).toEqual(["Ctrl+Shift+K"]);
  expect(desktopShortcutBindings("command-palette", "linux", true)).toEqual(["Ctrl+Shift+K"]);
  expect(desktopShortcutBindings("search-commands", "windows", true)).toEqual(["Ctrl+Shift+P"]);
  expect(desktopShortcutBindings("search-commands", "macos", true)).toEqual(["⇧⌘P"]);
  // Spaces Scope: Cmd+P on macOS only; Windows and Linux reach Spaces through root search (ADR-0065).
  expect(desktopShortcutBindings("search-spaces", "macos", true)).toEqual(["⌘P"]);
  expect(desktopShortcutBindings("search-spaces", "windows", true)).toEqual([]);
  expect(desktopShortcutBindings("search-spaces", "linux", true)).toEqual([]);
  expect(desktopShortcutBindings("settings", "macos", true)).toEqual(["⌘,"]);
  expect(desktopShortcutBindings("settings", "windows", true)).toEqual(["Ctrl+,"]);
  expect(desktopShortcutBindings("settings", "linux", false)).toEqual([]);
  expect(desktopShortcutBindings("command-palette", "macos", false)).toEqual([
    "Keyboard layout unconfirmed",
  ]);
  expect(desktopShortcutBindings("previous-tab", "macos", false)).toEqual([
    "Keyboard layout unconfirmed",
    "⌃⇧Tab",
  ]);
  expect(desktopShortcutBindings("next-tab", "macos", false)).toEqual([
    "Keyboard layout unconfirmed",
    "⌃Tab",
  ]);
});

test("binding, space, and numpad labels are all English", () => {
  expect(keyboardLayoutUnconfirmed).toBe("Keyboard layout unconfirmed");
  expect(shortcutTriggerLabel({ kind: "character", key: " ", modifiers: ["Control"] }, false)).toBe(
    "Ctrl+Space",
  );
  expect(shortcutChordLabel("Meta+NumpadAdd", "macos")).toBe("⌘Numpad +");
  expect(shortcutChordLabel("Ctrl+Shift+NumpadSubtract", "linux")).toBe("Ctrl+Shift+Numpad -");
  expect(DESKTOP_COMMAND_IDS).toContain("new-tab");
  expect(DESKTOP_COMMAND_IDS).toContain("new-terminal");
  expect(DESKTOP_COMMAND_IDS).toContain("toggle-right-panel");
  expect(DESKTOP_COMMAND_IDS).toContain("toggle-scratch");
  expect(desktopShortcutBindings("toggle-right-panel", "macos", true)).toEqual(["⌥⌘B"]);
  expect(desktopShortcutBindings("toggle-right-panel", "windows", true)).toEqual(["Ctrl+Alt+B"]);
  expect(desktopShortcutBindings("toggle-right-panel", "linux", true)).toEqual(["Ctrl+Alt+B"]);
  expect(desktopShortcutBindings("toggle-right-panel", "macos", false)).toEqual([
    keyboardLayoutUnconfirmed,
  ]);
  expect(desktopShortcutBindings("toggle-scratch", "macos", true)).toEqual(["⌘J"]);
  expect(desktopShortcutBindings("toggle-scratch", "windows", true)).toEqual(["Ctrl+`"]);
  expect(desktopShortcutBindings("toggle-scratch", "linux", true)).toEqual(["Ctrl+`"]);
  expect(desktopShortcutBindings("toggle-scratch", "macos", false)).toEqual([
    keyboardLayoutUnconfirmed,
  ]);
});

test("macOS labels print arrows, Backspace and Escape as a Mac keyboard does", () => {
  expect(desktopShortcutLabel("word-left", "macos")).toBe("⌥←");
  expect(desktopShortcutLabel("delete-line", "macos")).toBe("⌘⌫");
  expect(desktopShortcutLabel("leave-terminal-input", "macos")).toBe("⇧Esc");
  expect(desktopShortcutLabel("focus-pane-left", "windows")).toBe("Alt+Left");
  const left = { kind: "named", key: "ArrowLeft", modifiers: ["Alt"] } as const;
  expect(shortcutTriggerLabel({ ...left, modifiers: ["Alt"] }, true)).toBe("⌥←");
  expect(shortcutTriggerLabel({ ...left, modifiers: ["Alt"] }, false)).toBe("Alt+Left");
});

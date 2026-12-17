import {
  desktopPageZoomAction,
  explicitlyPassesShortcut,
  isAppleKeyboard,
  isTerminalEditShortcut,
  isTerminalViewShortcut,
  matchEffectiveShortcut,
  type ShortcutId,
} from "@sigo/keymap";
import type { DesktopPageZoom } from "@sigo/keymap/desktop-contract";

import { toast } from "../../ui/index.ts";
import type { ShortcutConfiguration } from "./shortcut-configuration.ts";
import { canRunShortcut, shortcutPress } from "./shortcut-key-ownership.ts";
import { shortcutAvailableNow } from "./shortcut-registry.ts";

// Keyboard action matching outside the terminal editor: which registered Workbench Command a press would run.

export const isApple = isAppleKeyboard(navigator.userAgent);

/** Electron terminal input uses the native clipboard directly; other editable areas preserve system paste. */
export function desktopSystemPaste(event: KeyboardEvent, configuration: ShortcutConfiguration) {
  return (
    configuration.environment.platform === "macos" &&
    event.metaKey &&
    !event.ctrlKey &&
    !event.altKey &&
    !event.shiftKey &&
    event.key.toLowerCase() === "v"
  );
}

export function nativePasteChord(event: KeyboardEvent, configuration: ShortcutConfiguration) {
  if (desktopSystemPaste(event, configuration)) return true;
  return (
    configuration.environment.platform !== "macos" &&
    event.ctrlKey &&
    !event.altKey &&
    !event.metaKey &&
    event.key.toLowerCase() === "v"
  );
}

export function isTerminalViewportCommand(id: ShortcutId) {
  return (
    isTerminalViewShortcut(id) ||
    id === "open-ready-explainer" ||
    id === "terminal-search" ||
    id === "redraw-terminal" ||
    id === "copy-terminal-id" ||
    id === "rename-pane" ||
    id === "copy" ||
    id === "paste"
  );
}

export function matchWebAction(
  event: KeyboardEvent,
  configuration: ShortcutConfiguration,
  viewportOnly = false,
) {
  return matchEffectiveShortcut(
    configuration.effective,
    configuration.environment,
    "terminal",
    shortcutPress(event),
    (id) =>
      viewportOnly
        ? isTerminalViewportCommand(id) && shortcutAvailableNow(id)
        : isTerminalEditShortcut(id) || shortcutAvailableNow(id),
  );
}

/** Web workbench shortcuts outside editors: root search, Next needs you while Peek is loading, and Scratch controls. */
export function matchWebWorkbenchAction(
  event: KeyboardEvent,
  configuration: ShortcutConfiguration,
) {
  const target = event.target;
  const peekRoot = target instanceof Element && target.matches(".terminal-peek");
  const inScratch = target instanceof Element && target.closest(".scratch-sheet") !== null;
  const inPeek =
    target instanceof Element &&
    target.closest('.file-peek-sheet, [data-slot="file-peek"], .terminal-peek') !== null;
  if (
    !peekRoot &&
    !inPeek &&
    target instanceof Element &&
    target.closest(
      "input, textarea, select, [contenteditable]:not([contenteditable=false]), [role=textbox], [role=dialog]:not(.scratch-sheet):not(.file-peek-sheet):not(.terminal-peek), [role=menu], [role=alertdialog]",
    )
  )
    return undefined;
  if (
    inPeek &&
    target instanceof Element &&
    target.closest(
      "input, textarea, select, [contenteditable]:not([contenteditable=false]), [role=textbox], [role=menu], [role=alertdialog]",
    )
  )
    return undefined;
  return matchEffectiveShortcut(
    configuration.effective,
    configuration.environment,
    "terminal",
    shortcutPress(event),
    (id) =>
      (id === "toggle-scratch" ||
        id === "copy-terminal-id" ||
        // Root search (ADR-0065) works from anywhere outside editors and dialogs, Workspaces included.
        id === "command-palette" ||
        // A close can leave nothing focused, or no workbench at all.
        id === "reopen-closed" ||
        (inScratch && id === "toggle-pane-zoom") ||
        (peekRoot
          ? id === "next-attention"
          : !inPeek &&
            (id === "toggle-files" || id === "toggle-right-panel" || id === "rename-pane"))) &&
      shortcutAvailableNow(id),
  );
}

export function dispatchPageZoom(
  event: KeyboardEvent,
  zoom: (action: DesktopPageZoom) => Promise<void>,
): boolean {
  const action = desktopPageZoomAction(event, isApple);
  if (!action) return false;
  void zoom(action).catch(() => toast.error("Could not adjust page zoom."));
  return true;
}

/** Evaluate an explicitly passed shortcut for forwarding to the host. */
export function passesToHost(event: KeyboardEvent, configuration: ShortcutConfiguration): boolean {
  return explicitlyPassesShortcut(
    configuration.effective,
    configuration.environment,
    shortcutPress(event),
  );
}

export { canRunShortcut };

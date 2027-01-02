import {
  desktopPageZoomAction,
  explicitlyPassesShortcut,
  isAppleKeyboard,
  isPaletteEntry,
  isTerminalEditShortcut,
  isTerminalViewShortcut,
  matchEffectiveShortcut,
  type ShortcutId,
} from "@sigo/keymap";
import type { DesktopPageZoom } from "@sigo/keymap/desktop-contract";

import { toast } from "../../ui/index.ts";
import { isTabOrPaneCommand, isWebWorkbenchCommand } from "./shortcut-commands.ts";
import type { ShortcutConfiguration } from "./shortcut-configuration.ts";
import { canRunShortcut, shortcutPress } from "./shortcut-key-ownership.ts";
import { shortcutAvailableNow } from "./shortcut-registry.ts";

// Keyboard action matching outside the terminal editor: which registered Command a press would run.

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

const SCRATCH = '[data-slot="scratch-sheet"]';
const PEEK = '[data-slot="terminal-peek"], [data-slot="file-peek"]';
const EDITOR =
  "input, textarea, select, [contenteditable]:not([contenteditable=false]), [role=textbox]";
const PALETTE = "[data-command-palette]";
const PEEK_KEEPS: ReadonlySet<ShortcutId> = new Set<ShortcutId>([
  "toggle-files",
  "show-changes",
  "toggle-right-panel",
  "rename-pane",
]);
const MODAL = "[role=dialog], [role=alertdialog], [role=menu]";

/** What the focus is in. Scratch and Peek lie over the tabs, which their keys must not change. */
type Surface = "workbench" | "scratch" | "peek" | "modal";

function surfaceOf(target: EventTarget | null): Surface {
  if (!(target instanceof Element)) return "workbench";
  const root = target.closest(`${MODAL}, ${SCRATCH}, ${PEEK}`);
  if (!root) return "workbench";
  if (root.matches(SCRATCH)) return "scratch";
  return root.matches(PEEK) ? "peek" : "modal";
}

/** Whether the surface in focus lets this Command run. It still has to be available. */
function runsOn(surface: Surface, id: ShortcutId): boolean {
  if (id === "open-scratch-as-pane") return surface === "scratch";
  return surface === "workbench" || !isTabOrPaneCommand(id);
}

/** Whether Commands on tabs and panes may run while the focus is here, and not in something over them. */
export function reachesPanes(focus: Element | null): boolean {
  return surfaceOf(focus) === "workbench";
}

/** A key of the tabs or panes, in a terminal that lies over them. It runs nothing, and no program gets it. */
export function isBlockedPaneKey(
  event: KeyboardEvent,
  configuration: ShortcutConfiguration,
): boolean {
  const surface = surfaceOf(event.target);
  if (surface !== "scratch" && surface !== "peek") return false;
  return (
    matchEffectiveShortcut(
      configuration.effective,
      configuration.environment,
      "terminal",
      shortcutPress(event),
      isTabOrPaneCommand,
    ) !== undefined
  );
}

export function matchWebAction(
  event: KeyboardEvent,
  configuration: ShortcutConfiguration,
  viewportOnly = false,
) {
  const surface = surfaceOf(event.target);
  return matchEffectiveShortcut(
    configuration.effective,
    configuration.environment,
    "terminal",
    shortcutPress(event),
    (id) =>
      viewportOnly
        ? isTerminalViewportCommand(id) && shortcutAvailableNow(id)
        : isTerminalEditShortcut(id) ||
          // A terminal keeps its keys from the list behind it.
          (id !== "find-in-view" && runsOn(surface, id) && shortcutAvailableNow(id)),
  );
}

/** Keys that move in, select or delete text. Control+Command is never one of them on a Mac. */
function editsText(event: KeyboardEvent): boolean {
  if (event.metaKey && event.ctrlKey) return false;
  return /^(?:Arrow\w+|Backspace|Delete|Home|End)$/.test(event.key);
}

/** Web workbench shortcuts outside a terminal. Text fields keep their keys, and so do dialogs. */
export function matchWebWorkbenchAction(
  event: KeyboardEvent,
  configuration: ShortcutConfiguration,
) {
  const element = event.target instanceof Element ? event.target : undefined;
  const surface = surfaceOf(event.target);
  const editor = element?.closest(EDITOR);
  const composer = editor?.closest('[data-slot="chat-composer"]');

  function runsHere(id: ShortcutId): boolean {
    // The key that opened the palette closes it again.
    if (surface === "modal") return isPaletteEntry(id) && Boolean(element?.closest(PALETTE));
    if (editor) {
      if (surface !== "workbench") return false;
      // As the find of a browser, it is reached from every text field. In its own field it selects the text.
      if (id === "find-in-view") return true;
      return isPaletteEntry(id) || (Boolean(composer) && isTabOrPaneCommand(id));
    }
    if (surface === "scratch" && (id === "toggle-pane-zoom" || id === "open-scratch-as-pane"))
      return true;
    if (surface === "peek") {
      if (id === "next-attention") return element?.matches(PEEK) ?? false;
      if (PEEK_KEEPS.has(id)) return false;
    }
    return runsOn(surface, id) && isWebWorkbenchCommand(id);
  }

  if (editor && editsText(event)) return undefined;
  return matchEffectiveShortcut(
    configuration.effective,
    configuration.environment,
    "terminal",
    shortcutPress(event),
    (id) => runsHere(id) && shortcutAvailableNow(id),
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

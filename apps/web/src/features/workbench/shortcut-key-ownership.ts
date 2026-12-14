import { isHardProtectedShortcut, TERMINAL_EDIT_SHORTCUTS, type ShortcutId } from "@sigo/keymap";

import { isDesktopBindings } from "./shortcut-registry.ts";
import { isComposingKey, terminalCompositionState } from "./terminal-keyboard-scope.ts";
import {
  confirmedOptionKey,
  observeOptionSide,
  optionModeForInput,
} from "./terminal-option-keys.ts";

// Key ownership for the shortcut capture layer: who consumed a physical key on keydown, whether the key
// may run an action, and the native paste/forward permissions attached to that one DOM event.

export function shortcutPress(event: KeyboardEvent) {
  return {
    key: event.key,
    code: event.code,
    ctrlKey: event.ctrlKey,
    altKey: event.altKey,
    metaKey: event.metaKey,
    shiftKey: event.shiftKey,
  };
}

export function canRunShortcut(event: KeyboardEvent): boolean {
  return (
    !event.defaultPrevented &&
    event.cancelable &&
    !isComposingKey(event) &&
    !event.composedPath().some((target) => terminalCompositionState(target)?.isComposing()) &&
    !isHardProtectedShortcut({
      ...shortcutPress(event),
      altGraph: event.getModifierState("AltGraph"),
    })
  );
}

export const pageZoomKey = Symbol();
export let nativePasteGesture: { target: EventTarget; identity: string } | undefined;
export const consumedKeys = new Map<string, ShortcutId | typeof pageZoomKey | null>();
// Grant permission only for this DOM event; key repeat and release belong to the terminal view that received keydown.
const forwardedHostKeys = new WeakSet<KeyboardEvent>();
const editingKeys = new WeakMap<KeyboardEvent, (typeof TERMINAL_EDIT_SHORTCUTS)[number]>();

export function isForwardedHostKey(event: KeyboardEvent): boolean {
  return forwardedHostKeys.has(event);
}

export function forwardHostKey(event: KeyboardEvent): void {
  forwardedHostKeys.add(event);
}

export function markEditingKey(event: KeyboardEvent, id: (typeof TERMINAL_EDIT_SHORTCUTS)[number]) {
  editingKeys.set(event, id);
}

export function setNativePasteGesture(
  gesture: { target: EventTarget; identity: string } | undefined,
) {
  nativePasteGesture = gesture;
}

export const terminalKeyPolicy = {
  legacyEdit: (event: KeyboardEvent) => editingKeys.get(event),
  optionMode: () => optionModeForInput(isDesktopBindings() ? "desktop" : "web"),
  optionKey: confirmedOptionKey,
  optionSideObserved: (side: "left" | "right") =>
    observeOptionSide(isDesktopBindings() ? "desktop" : "web", side),
};

function keyIdentity(event: KeyboardEvent): string | undefined {
  if (event.code && event.code !== "Unidentified") return event.code;
  if (event.key === "Enter") return event.location === 3 ? "NumpadEnter" : "Enter";
  if (/^(?:Escape|Arrow(?:Up|Down|Left|Right)|F\d{1,2})$/.test(event.key)) return event.key;
  return undefined;
}

export { keyIdentity };

/** Preserve native behavior on initial keydown (e.g. Enter activating a button); repeats and keyup remain owned by the current control. */
export function retainFocusKey(event: KeyboardEvent): boolean {
  const identity = keyIdentity(event);
  if (!identity || event.repeat || !canRunShortcut(event)) return false;
  consumedKeys.set(identity, null);
  return true;
}

function consume(event: KeyboardEvent) {
  event.preventDefault();
  event.stopPropagation();
}

/** Viewport focus actions are matched by the viewport; post-keydown ownership still tracks at the window level. */
export function consumeFocusKey(event: KeyboardEvent): boolean {
  if (!retainFocusKey(event)) return false;
  consume(event);
  return true;
}

/** Consume only the single subsequent paste event on the same input target from this native paste gesture. */
export function consumeNativePaste(event: Event): boolean {
  if (!nativePasteGesture || nativePasteGesture.target !== event.target) return false;
  nativePasteGesture = undefined;
  return true;
}

export function resetConsumedKeys() {
  nativePasteGesture = undefined;
  consumedKeys.clear();
}

/** Keyup releases ownership so the key can run again on the next press. */
export function onKeyUp(event: KeyboardEvent) {
  const identity = keyIdentity(event);
  if (nativePasteGesture?.identity === identity) nativePasteGesture = undefined;
  if (identity && consumedKeys.delete(identity)) consume(event);
}

import type { CommandPlatform, ItemAction } from "@sigo/commands";
import type { KeyboardEvent as ReactKeyboardEvent } from "react";

import { actionPanelChord, pressMatchesChord } from "./palette-chords.ts";
import { canRunShortcut, isComposingKey } from "./shortcuts.ts";

// Key handling of the Command palette and its action panel (ADR-0065). Both go through the same two steps:
// `guardPaletteKeys` at the key entry (the dialog's capture phase, so the Results list, the action panel, and cmdk see
// nothing while an IME composes), then `itemKeyIntent` for the chords acting on an item.

/** Whether an IME owns this key press (`isComposing`, or keyCode 229 while the browser still reports composition). */
export function isPaletteComposing(event: KeyboardEvent): boolean {
  return isComposingKey(event);
}

/** Key entry of the whole palette, action panel included: while an IME composes, every key belongs to the IME. */
export function guardPaletteKeys(event: ReactKeyboardEvent): void {
  if (isPaletteComposing(event.nativeEvent)) event.stopPropagation();
}

/** What a press means for an item's Commands. */
export type ItemKeyIntent =
  /** The action panel chord (`Cmd+K` / `Ctrl+K`): open the panel on the selection, or close the open panel. */
  | { readonly kind: "action-panel" }
  /** A Command whose binding is this press, such as the alternate open (`Cmd+Enter`). */
  | { readonly kind: "run"; readonly id: string }
  /** A modified Enter no Command takes: swallowed, so it never falls back to the row's primary Command. */
  | { readonly kind: "swallow" };

const MODIFIED_ENTER = (event: KeyboardEvent) =>
  event.key === "Enter" && (event.metaKey || event.ctrlKey || event.altKey || event.shiftKey);

/**
 * Chords on an item, read from its Commands' registry bindings so the keys match the shortcuts the rows show. Plain
 * Enter is left to the list (the row's own choice). Unavailable Commands never run from a chord.
 */
export function itemKeyIntent(
  event: KeyboardEvent,
  platform: CommandPlatform,
  actions: readonly ItemAction[],
): ItemKeyIntent | undefined {
  if (!canRunShortcut(event)) return undefined;
  if (pressMatchesChord(actionPanelChord(platform), event)) return { kind: "action-panel" };
  const chorded = actions.find(
    ({ bindings, availability }) =>
      availability.available &&
      bindings[platform].some((chord) => chord !== "Enter" && pressMatchesChord(chord, event)),
  );
  if (chorded) return { kind: "run", id: chorded.id };
  return MODIFIED_ENTER(event) ? { kind: "swallow" } : undefined;
}

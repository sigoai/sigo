// Key grammar of the Command palette (ADR-0065): `Esc` leaves an open action panel, then clears the query, then goes
// back one Scope, then closes; `Tab` goes deeper and keeps normal focus movement when there is nothing deeper; `⌫` on
// an empty query removes the chip. While an IME composes, every key belongs to the IME. Pure, so every platform shares
// one grammar; extend `resolvePaletteKey` with new keys (going inside a Space) instead of handling them beside it.

import type { PaletteItem, Scope } from "./palette-item.ts";
import { currentScope, scopeByName, type ScopeStack } from "./scope.ts";

/** The parts of a key press the palette grammar reads. */
export interface PaletteKeyPress {
  readonly key: string;
  /** An IME composition is active (`isComposing` or key code 229). */
  readonly composing: boolean;
  readonly metaKey: boolean;
  readonly ctrlKey: boolean;
  readonly altKey: boolean;
  readonly shiftKey: boolean;
}

/** Palette state the grammar decides from. */
export interface PaletteKeyState {
  readonly query: string;
  readonly stack: ScopeStack;
  /** The selected item's action panel is open over the Results (SIGO-741); `Esc` goes back to the list first. */
  readonly actionsOpen?: boolean;
  /** The selected row's item; `Tab` goes inside it when it is enterable (a Space's tabs and terminals, SIGO-743). */
  readonly selected?: Pick<PaletteItem, "ref" | "enterable"> | undefined;
}

export type PaletteKeyAction =
  | { readonly kind: "clear-query" }
  | { readonly kind: "pop-scope" }
  | { readonly kind: "close" }
  /** Go one level deeper; the query is cleared. */
  | { readonly kind: "push-scope"; readonly scope: Scope }
  /** Leave the action panel and return to the Results list; the query and Scope stay. */
  | { readonly kind: "close-actions" };

function plain(press: PaletteKeyPress): boolean {
  return !press.metaKey && !press.ctrlKey && !press.altKey && !press.shiftKey;
}

/** What a key does in the palette, or `undefined` when the key keeps its normal behavior. */
export function resolvePaletteKey(
  press: PaletteKeyPress,
  state: PaletteKeyState,
): PaletteKeyAction | undefined {
  if (press.composing || !plain(press)) return undefined;
  // The action panel has its own search field: only `Esc` (back to the list) belongs to the palette grammar there.
  if (state.actionsOpen) return press.key === "Escape" ? { kind: "close-actions" } : undefined;
  switch (press.key) {
    case "Escape":
      if (state.query) return { kind: "clear-query" };
      return state.stack.length > 0 ? { kind: "pop-scope" } : { kind: "close" };
    case "Tab": {
      // A typed Scope name wins over the selected row: `spaces` + Tab locks Spaces even if a Space is selected.
      const named = state.stack.length === 0 ? scopeByName(state.query) : undefined;
      if (named) return { kind: "push-scope", scope: named };
      const { selected } = state;
      return selected?.enterable
        ? { kind: "push-scope", scope: { kind: "inside", container: selected.ref } }
        : undefined;
    }
    case "Backspace":
      return !state.query && state.stack.length > 0 ? { kind: "pop-scope" } : undefined;
    default:
      return undefined;
  }
}

/** Footer hint on the right: what `Esc` (or `⌫` on a chip with an empty query) does next. */
export function escapeHint(state: PaletteKeyState): string {
  if (state.actionsOpen) return "esc Back";
  if (state.query) return "esc Clear";
  const scope = currentScope(state.stack);
  // Inside a Space, Esc goes back to where `Tab` entered it (DeskPalette `inside`).
  if (scope?.kind === "inside") return "esc Back";
  return scope ? "⌫ All results" : "esc Close";
}

// Key grammar of the Command palette (ADR-0065): `Esc` clears the query, then goes back one Scope, then closes;
// `Tab` goes deeper and keeps normal focus movement when there is nothing deeper; `⌫` on an empty query removes the
// chip. While an IME composes, every key belongs to the IME. Pure, so every platform shares one grammar; extend
// `resolvePaletteKey` with new keys (action panel, going inside a Space) instead of handling them beside it.

import type { Scope } from "./palette-item.ts";
import { scopeByName, type ScopeStack } from "./scope.ts";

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
}

export type PaletteKeyAction =
  | { readonly kind: "clear-query" }
  | { readonly kind: "pop-scope" }
  | { readonly kind: "close" }
  /** Go one level deeper; the query is cleared. */
  | { readonly kind: "push-scope"; readonly scope: Scope };

function plain(press: PaletteKeyPress): boolean {
  return !press.metaKey && !press.ctrlKey && !press.altKey && !press.shiftKey;
}

/** What a key does in the palette, or `undefined` when the key keeps its normal behavior. */
export function resolvePaletteKey(
  press: PaletteKeyPress,
  state: PaletteKeyState,
): PaletteKeyAction | undefined {
  if (press.composing || !plain(press)) return undefined;
  switch (press.key) {
    case "Escape":
      if (state.query) return { kind: "clear-query" };
      return state.stack.length > 0 ? { kind: "pop-scope" } : { kind: "close" };
    case "Tab": {
      if (state.stack.length > 0) return undefined;
      const scope = scopeByName(state.query);
      return scope && { kind: "push-scope", scope };
    }
    case "Backspace":
      return !state.query && state.stack.length > 0 ? { kind: "pop-scope" } : undefined;
    default:
      return undefined;
  }
}

/** Footer hint on the right: what `Esc` (or `⌫` on a chip with an empty query) does next. */
export function escapeHint(state: PaletteKeyState): string {
  if (state.query) return "esc Clear";
  return state.stack.length > 0 ? "⌫ All results" : "esc Close";
}

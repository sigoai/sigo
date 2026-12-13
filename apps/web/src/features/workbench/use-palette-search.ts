import {
  currentScope,
  popScope,
  pushScope,
  resolvePaletteKey,
  scopeKey,
  splitScopePrefix,
  type PaletteKeyAction,
  type PaletteKeyState,
  type Scope,
  type ScopeStack,
} from "@sigo/commands";
import { useState } from "react";

import { isComposingKey } from "./shortcuts.ts";

// Search field state of the Command palette (ADR-0065, decision 0130): the query, the Scope stack (also the palette's
// back stack), and the Result whose action panel is open (SIGO-741). The palette opens fresh at the root, or in the
// Scope its entry shortcut asked for; changing the query or Scope closes the action panel.
// Keys go through `resolvePaletteKey` (the shared key grammar) and `runKey`; add new palette keys there.

/** Key press fields the palette grammar reads, from a DOM keyboard event. */
function paletteKeyPress(event: KeyboardEvent) {
  return {
    key: event.key,
    composing: isComposingKey(event),
    metaKey: event.metaKey,
    ctrlKey: event.ctrlKey,
    altKey: event.altKey,
    shiftKey: event.shiftKey,
  };
}

function openingStack(initialScope: Scope | undefined): ScopeStack {
  return initialScope ? [initialScope] : [];
}

export function usePaletteSearch(open: boolean, initialScope: Scope | undefined) {
  const [query, setQuery] = useState("");
  const [stack, setStack] = useState<ScopeStack>(() =>
    openingStack(open ? initialScope : undefined),
  );
  // Result id whose action panel is open (DeskPalette `actions`); empty when the Results list has the keys.
  const [actionsFor, setActionsFor] = useState("");
  const [wasOpen, setWasOpen] = useState(open);
  if (open !== wasOpen) {
    setWasOpen(open);
    setQuery("");
    setStack(openingStack(open ? initialScope : undefined));
    setActionsFor("");
  }
  const scope = currentScope(stack);

  /** Typing `>`, `@`, or `#` at the start of a root query locks Commands, Bots, or Tasks. */
  function changeQuery(next: string) {
    const prefixed = stack.length === 0 ? splitScopePrefix(next) : undefined;
    setActionsFor("");
    if (prefixed) {
      setStack(pushScope(stack, prefixed.scope));
      setQuery(prefixed.query);
      return;
    }
    setQuery(next);
  }

  function enter(next: Scope) {
    setStack(pushScope(stack, next));
    setQuery("");
    setActionsFor("");
  }

  function back() {
    setStack(popScope(stack));
    setQuery("");
    setActionsFor("");
  }

  /**
   * What a key does in the palette; `undefined` keeps the key's normal behavior (including IME composition).
   * `actionsOpen` is whether the action panel is shown: its Result may have left the Results since it opened.
   * `selected` is the selected row's item; `Tab` goes inside it when it is enterable (SIGO-743).
   */
  function keyAction(
    event: KeyboardEvent,
    actionsOpen: boolean,
    selected?: PaletteKeyState["selected"],
  ): PaletteKeyAction | undefined {
    return resolvePaletteKey(paletteKeyPress(event), { query, stack, actionsOpen, selected });
  }

  /** Runs a palette key action; returns false for `close`, which the dialog performs itself. */
  function runKey(action: PaletteKeyAction): boolean {
    switch (action.kind) {
      case "clear-query":
        setQuery("");
        return true;
      case "pop-scope":
        back();
        return true;
      case "push-scope":
        enter(action.scope);
        return true;
      case "close-actions":
        setActionsFor("");
        return true;
      case "close":
        return false;
    }
  }

  return {
    query,
    stack,
    scope,
    /** Identifies what the Results list shows; a user's row choice only holds while it is unchanged. */
    searchKey: JSON.stringify([scopeKey(scope), query]),
    actionsFor,
    /** Opens the action panel for a Result id; `""` returns to the Results list. */
    showActions: setActionsFor,
    changeQuery,
    enter,
    back,
    keyAction,
    runKey,
  };
}

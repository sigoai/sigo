import {
  currentScope,
  popScope,
  pushScope,
  resolvePaletteKey,
  scopeKey,
  splitScopePrefix,
  type PaletteKeyAction,
  type Scope,
  type ScopeStack,
} from "@sigo/commands";
import { useState } from "react";

import { isComposingKey } from "./shortcuts.ts";

// Search field state of the Command palette (ADR-0065, decision 0130): the query and the Scope stack, which is also
// the palette's back stack. The palette opens fresh at the root, or in the Scope its entry shortcut asked for.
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
  const [wasOpen, setWasOpen] = useState(open);
  if (open !== wasOpen) {
    setWasOpen(open);
    setQuery("");
    setStack(openingStack(open ? initialScope : undefined));
  }
  const scope = currentScope(stack);

  /** Typing `>`, `@`, or `#` at the start of a root query locks Commands, Bots, or Tasks. */
  function changeQuery(next: string) {
    const prefixed = stack.length === 0 ? splitScopePrefix(next) : undefined;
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
  }

  function back() {
    setStack(popScope(stack));
    setQuery("");
  }

  /** What a key does in the palette; `undefined` keeps the key's normal behavior (including IME composition). */
  function keyAction(event: KeyboardEvent): PaletteKeyAction | undefined {
    return resolvePaletteKey(paletteKeyPress(event), { query, stack });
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
    changeQuery,
    enter,
    back,
    keyAction,
    runKey,
  };
}

import type { TerminalSearchState, TerminalView } from "@sigo/terminal-view";
import { useLayoutEffect, useRef, useState } from "react";

import { useShortcut } from "./shortcuts.ts";

interface SearchTarget {
  readonly target: string;
  readonly active: boolean;
  readonly focusOutput: () => void;
}

export function useTerminalSearch({ target, active, focusOutput }: SearchTarget) {
  const terminal = useRef<TerminalView | null>(null);
  const returnToInput = useRef(false);
  const [available, setAvailable] = useState(false);
  const [opened, setOpened] = useState(false);
  const [query, setQuery] = useState("");
  const [caseSensitive, setCaseSensitive] = useState(false);
  const [result, setResult] = useState<TerminalSearchState>();

  function reset() {
    setOpened(false);
    setQuery("");
    setCaseSensitive(false);
    setResult(undefined);
  }

  if (!active && opened) reset();

  useLayoutEffect(() => {
    if (!active) terminal.current?.clearSearch();
  }, [active]);

  function open(allowUnavailable: boolean) {
    const view = terminal.current;
    if (
      !active ||
      opened ||
      !view ||
      view.isComposing() ||
      (!view.searchAvailable() && !allowUnavailable)
    )
      return false;
    returnToInput.current = view.hasFocus();
    setOpened(true);
  }

  function close() {
    const view = terminal.current;
    view?.clearSearch();
    reset();
    if (returnToInput.current && view && active) view.focus();
    else focusOutput();
  }

  function search(value: string, exact: boolean) {
    setQuery(value);
    const view = terminal.current;
    if (view) void view.search(value, { caseSensitive: exact });
  }

  function changeCase() {
    const exact = !caseSensitive;
    setCaseSensitive(exact);
    search(query, exact);
  }

  function step(direction: 1 | -1) {
    const view = terminal.current;
    if (!canStep || !view) return false;
    view.searchStep(direction);
  }

  const canStep =
    active && opened && available && result?.index != null && result.status !== "page-loading";
  useShortcut("terminal-search", () => open(false), {
    registered: active,
    available,
    target,
    unavailableReason: "Search is not supported in the current terminal.",
  });
  useShortcut("search-next", () => step(1), {
    registered: active && opened,
    available: canStep,
    target,
  });
  useShortcut("search-previous", () => step(-1), {
    registered: active && opened,
    available: canStep,
    target,
  });

  function attach(view: TerminalView) {
    terminal.current = view;
    setAvailable(view.searchAvailable());
    const stopResult = view.on("search", setResult);
    const stopAvailability = view.on("searchAvailability", setAvailable);
    return () => {
      stopResult();
      stopAvailability();
      if (terminal.current !== view) return;
      terminal.current = null;
      setAvailable(false);
      reset();
    };
  }

  return {
    attach,
    open: () => open(true),
    close,
    opened: active && opened,
    available,
    canStep,
    query,
    result,
    caseSensitive,
    changeCase,
    setQuery,
    search: (value: string) => search(value, caseSensitive),
    step,
    retryPage: () => terminal.current?.retrySearchPage(),
  };
}

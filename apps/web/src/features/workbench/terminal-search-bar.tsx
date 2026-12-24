import { useStore } from "@sigo/state/react";
import { ArrowDown, ArrowUp, X } from "lucide-react";
import { useEffect, useRef, type KeyboardEvent } from "react";

import { Button, Toggle } from "../../ui/index.ts";
import { searchStatus, type TerminalSearch } from "./terminal-search.ts";

/** The bar of the TerminalSearch board. It lies over the terminal, which keeps its size. */
export function TerminalSearchBar({
  search,
  onClosed,
}: {
  search: TerminalSearch;
  /** Gives the keyboard back to the terminal. */
  onClosed: () => void;
}) {
  const state = useStore(search.store, (current) => current);
  const input = useRef<HTMLInputElement>(null);
  const { open } = state;
  useEffect(() => {
    if (open) input.current?.focus();
  }, [open]);
  if (!open) return null;

  const close = () => {
    search.close();
    onClosed();
  };
  const onKeyDown = (event: KeyboardEvent) => {
    // Enter and Escape first belong to an input method that is composing.
    if (event.nativeEvent.isComposing) return;
    if (event.key === "Escape") close();
    else if (event.key === "Enter" && event.target === input.current)
      (event.shiftKey ? search.previous : search.next)();
    else return;
    event.preventDefault();
  };
  const failed = state.phase === "failed";
  const still = state.total === 0;
  return (
    <div
      role="search"
      data-terminal-search
      onKeyDown={onKeyDown}
      className="absolute top-2 right-2 z-10 flex w-95 max-w-[calc(100%-(--spacing(4)))] items-center gap-0.5 rounded-card bg-surface-popover py-1 pr-1 pl-3 text-body text-fg-on-popover shadow-overlay ring-1 ring-line-overlay"
    >
      <input
        ref={input}
        aria-label="Search this terminal"
        placeholder="Search this terminal"
        autoComplete="off"
        autoCorrect="off"
        autoCapitalize="off"
        spellCheck={false}
        value={state.query}
        onChange={(event) => search.setQuery(event.target.value)}
        className="min-w-0 flex-1 border-0 bg-transparent p-0 text-fg outline-none placeholder:text-fg-subtle"
      />
      <span role="status" className="mx-1.5 flex-none text-label text-fg-subtle tabular-nums">
        {searchStatus(state)}
      </span>
      {failed ? (
        <Button type="button" variant="secondary" size="small" onClick={search.retry}>
          Try again
        </Button>
      ) : (
        <>
          <Toggle
            size="sm"
            aria-label="Match case"
            title="Match case"
            checked={state.caseSensitive}
            onCheckedChange={search.toggleCase}
            label="Aa"
          />
          <Button
            type="button"
            variant="ghost"
            size="small"
            iconOnly
            aria-label="Previous"
            title="Previous ⇧⏎"
            disabled={still}
            onClick={search.previous}
          >
            <ArrowUp aria-hidden="true" />
          </Button>
          <Button
            type="button"
            variant="ghost"
            size="small"
            iconOnly
            aria-label="Next"
            title="Next ⏎"
            disabled={still}
            onClick={search.next}
          >
            <ArrowDown aria-hidden="true" />
          </Button>
        </>
      )}
      <Button
        type="button"
        variant="ghost"
        size="small"
        iconOnly
        aria-label="Close"
        title="Close Esc"
        onClick={close}
      >
        <X aria-hidden="true" />
      </Button>
    </div>
  );
}

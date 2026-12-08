import type { TerminalSearchState } from "@sigo/terminal-view";
import { ChevronDown, ChevronUp, X } from "lucide-react";
import { useId, useLayoutEffect, useRef, type KeyboardEvent } from "react";

import { Button, Input } from "../../ui/index.ts";
import { consumeFocusKey, isApple, runShortcut } from "./shortcuts.ts";

/** Search query limit (characters): the local terminal engine scans screen by screen, so overly long queries are pointless. */
const MAX_TERMINAL_SEARCH_QUERY = 1024;
const SEARCH_BUTTON_DISABLED_CLASS =
  "aria-disabled:cursor-default aria-disabled:bg-fill-faint aria-disabled:text-fg-disabled aria-disabled:hover:bg-fill-faint";

interface SearchBarProps {
  readonly query: string;
  readonly available: boolean;
  readonly caseSensitive: boolean;
  readonly canStep: boolean;
  readonly result: TerminalSearchState | undefined;
  readonly close: () => void;
  readonly changeCase: () => void;
  readonly search: (query: string) => void;
  readonly setQuery: (query: string) => void;
  readonly step: (direction: 1 | -1) => void;
  readonly retryPage: () => void;
}

function statusText(available: boolean, result?: TerminalSearchState): string {
  if (!available || result?.status === "unavailable")
    return "Search is not supported in the current terminal.";
  if (!result || result.status === "idle")
    return "Search the current terminal's screen and loaded history";
  if (result.waitingForScreen) return "Waiting for the terminal screen to update…";
  if (result.status === "loading") return "Searching…";
  if (result.status === "error") return "Search failed. Try again.";
  if (result.status === "refresh-error")
    return "The terminal screen is still changing. Try the search again.";
  if (result.total === 0)
    return result.refreshed ? "Terminal output changed. No matches" : "No matches";
  const { range, index, total } = result;
  const reset = result.refreshed ? "Terminal output changed; restarted from item 1. " : "";
  const current = index === null ? reset : `${reset}Item ${index + 1}`;
  const returned = range.end - range.start;
  if (result.targetIndex !== undefined && index !== null) {
    if (result.status === "page-loading")
      return `Loading item ${result.targetIndex + 1}… current item ${index + 1} of ${total}.`;
    if (result.status === "page-error")
      return `Failed to load item ${result.targetIndex + 1}. Current item ${index + 1} of ${total}.`;
  }
  if (result.paged && returned < total)
    return index === null
      ? `${reset}${total} items; ${returned} items loaded on the current page.`
      : `${current} of ${total}; ${returned} items loaded on the current page.`;
  return returned < total
    ? index === null
      ? `${reset}Can step through ${returned} of ${total} items; results truncated.`
      : `${current}, can step through ${returned} of ${total} items; results truncated.`
    : index === null
      ? `${reset}${total} items`
      : `${current} of ${total}`;
}

export function TerminalSearchBar({
  query,
  available,
  caseSensitive,
  canStep,
  result,
  close,
  changeCase,
  search,
  setQuery,
  step,
  retryPage,
}: SearchBarProps) {
  const input = useRef<HTMLInputElement>(null);
  const closeButton = useRef<HTMLButtonElement>(null);
  const composing = useRef(false);
  const statusId = useId();
  const pageFailed = result?.status === "page-error";
  const searchFailed = result?.status === "error" || result?.status === "refresh-error";
  useLayoutEffect(() => {
    const target = input.current?.readOnly ? closeButton.current : input.current;
    target?.focus({ preventScroll: true });
  }, []);

  function onKeyDown(event: KeyboardEvent<HTMLElement>) {
    if (composing.current || event.altKey || event.ctrlKey) return;
    if (event.key === "Escape" && !event.metaKey && !event.shiftKey) {
      if (consumeFocusKey(event.nativeEvent)) close();
      return;
    }
    const fromQuery = event.target === input.current;
    const enter = fromQuery && !event.metaKey && event.key === "Enter";
    const macFind = isApple && event.metaKey && event.key.toLowerCase() === "g";
    if (!enter && !macFind) return;
    if (enter && !event.shiftKey && available && pageFailed) {
      if (consumeFocusKey(event.nativeEvent)) retryPage();
      return;
    }
    if (enter && available && searchFailed && consumeFocusKey(event.nativeEvent)) {
      search(query);
      return;
    }
    if (canStep && consumeFocusKey(event.nativeEvent))
      runShortcut(event.shiftKey ? "search-previous" : "search-next");
  }

  return (
    <section
      role="search"
      data-terminal-search=""
      aria-label="Search current terminal"
      onKeyDown={onKeyDown}
      className="absolute inset-x-2 top-2 z-20 ml-auto grid max-w-md gap-2 rounded-card border border-line-hair bg-surface-card p-3 font-sans text-body text-fg shadow-lift"
    >
      <div className="flex flex-wrap items-center gap-2">
        <Input
          ref={input}
          type="search"
          size="sm"
          aria-label="Find terminal content"
          aria-describedby={statusId}
          placeholder="Find terminal content"
          className="h-7 min-w-32 flex-1 px-3.5 py-0 text-body"
          value={query}
          maxLength={MAX_TERMINAL_SEARCH_QUERY}
          readOnly={!available}
          onCompositionStart={() => {
            composing.current = true;
          }}
          onCompositionEnd={(event) => {
            composing.current = false;
            search(event.currentTarget.value);
          }}
          onChange={(event) => {
            const value = event.currentTarget.value;
            if (composing.current) setQuery(value);
            else search(value);
          }}
        />
        <Button
          type="button"
          size="small"
          className={`aria-pressed:bg-accent-dim aria-pressed:text-fg-on-accent-dim aria-pressed:hover:bg-accent-dim ${SEARCH_BUTTON_DISABLED_CLASS}`}
          aria-pressed={caseSensitive}
          aria-disabled={!available}
          onClick={() => {
            if (available) changeCase();
          }}
        >
          Match case
        </Button>
        <Button
          type="button"
          size="small"
          iconOnly
          aria-label="Previous match"
          aria-keyshortcuts={isApple ? "Shift+Enter Meta+Shift+G" : "Shift+Enter"}
          aria-disabled={!canStep}
          className={SEARCH_BUTTON_DISABLED_CLASS}
          onClick={() => {
            if (canStep) step(-1);
          }}
        >
          <ChevronUp aria-hidden="true" />
        </Button>
        <Button
          type="button"
          size="small"
          iconOnly
          aria-label="Next match"
          aria-keyshortcuts={isApple ? "Enter Meta+G" : "Enter"}
          aria-disabled={!canStep}
          className={SEARCH_BUTTON_DISABLED_CLASS}
          onClick={() => {
            if (canStep) step(1);
          }}
        >
          <ChevronDown aria-hidden="true" />
        </Button>
        <Button
          ref={closeButton}
          type="button"
          size="small"
          iconOnly
          aria-label="Close search"
          onClick={close}
        >
          <X aria-hidden="true" />
        </Button>
      </div>
      <p id={statusId} role="status" aria-live="polite" className="m-0 text-body text-fg-muted">
        {statusText(available, result)}
      </p>
      {available && (pageFailed || searchFailed) && (
        <div className="flex items-center gap-2">
          <Button
            type="button"
            size="small"
            onClick={() => {
              input.current?.focus({ preventScroll: true });
              if (pageFailed) retryPage();
              else search(query);
            }}
          >
            {pageFailed ? "Retry loading matches" : "Retry search"}
          </Button>
        </div>
      )}
    </section>
  );
}

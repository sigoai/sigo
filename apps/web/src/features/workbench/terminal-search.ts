import { createStore, type ManagedStore } from "@sigo/state";
import type { SearchMatches } from "@sigo/terminal-engine/bindings";

export interface TerminalSearchState {
  readonly open: boolean;
  readonly query: string;
  readonly caseSensitive: boolean;
  /** `searching` shows only when the answer takes a moment. */
  readonly phase: "idle" | "searching" | "found" | "failed";
  readonly total: number;
  /** The number of the active match, from 1; 0 without matches. */
  readonly active: number;
}

/** Matches with their lines counted like `TerminalCell`, four numbers each. */
export interface FoundMatches {
  readonly total: number;
  readonly matches: Uint32Array;
}

export interface TerminalSearch {
  readonly store: ManagedStore<TerminalSearchState>;
  readonly open: () => void;
  readonly close: () => void;
  readonly setQuery: (query: string) => void;
  readonly toggleCase: () => void;
  readonly next: () => void;
  readonly previous: () => void;
  readonly retry: () => void;
  /** New output came: the matches may have changed. */
  readonly outputChanged: () => void;
  readonly dispose: () => void;
}

const CLOSED: TerminalSearchState = {
  open: false,
  query: "",
  caseSensitive: false,
  phase: "idle",
  total: 0,
  active: 0,
};
/** The board shows "Searching" after this long. */
const SEARCHING_MS = 300;
/** A search reads the whole history, so output refreshes it at most this often. */
const REFRESH_MS = 200;

/** Searches the history and the screen, and keeps the active match while new output arrives. */
export function createTerminalSearch(options: {
  matches: Pick<
    SearchMatches,
    "setQuery" | "found" | "refreshed" | "next" | "previous" | "total" | "active"
  >;
  run: (query: string, caseSensitive: boolean) => Promise<FoundMatches>;
  /** Bring a line into view. */
  show: (line: number) => void;
  /** The matches to draw changed. */
  changed: () => void;
}): TerminalSearch {
  const { matches, run, show, changed } = options;
  const store = createStore<TerminalSearchState>(() => CLOSED);
  /** Counts searches, so that an old answer never replaces a newer one. */
  let latest = 0;
  let busy = false;
  let outdated = false;
  let slow: ReturnType<typeof setTimeout> | undefined;
  let refresh: ReturnType<typeof setTimeout> | undefined;

  function publish(change: Partial<TerminalSearchState> = {}) {
    store.setState({ total: matches.total, active: matches.active, ...change });
    changed();
  }

  function stop() {
    latest += 1;
    busy = false;
    outdated = false;
    clearTimeout(slow);
    clearTimeout(refresh);
    refresh = undefined;
  }

  async function search(again: boolean): Promise<void> {
    stop();
    const mine = latest;
    const { query, caseSensitive } = store.getState();
    if (!again) {
      matches.setQuery(query, caseSensitive);
      if (query === "") return publish({ phase: "idle" });
      slow = setTimeout(() => store.setState({ phase: "searching" }), SEARCHING_MS);
    }
    busy = true;
    const found = await run(query, caseSensitive).catch(() => undefined);
    if (mine !== latest) return;
    busy = false;
    clearTimeout(slow);
    if (!found) return publish({ phase: "failed" });
    if (again) matches.refreshed(found.matches, found.total);
    else {
      const line = matches.found(found.matches, found.total);
      if (line !== undefined) show(line);
    }
    publish({ phase: "found" });
    if (outdated) refreshLater();
  }

  function refreshLater() {
    outdated = false;
    refresh ??= setTimeout(() => {
      refresh = undefined;
      void search(true);
    }, REFRESH_MS);
  }

  function move(to: "next" | "previous") {
    const line = matches[to]();
    if (line === undefined) return;
    show(line);
    publish();
  }

  return {
    store,
    open: () => store.setState({ open: true }),
    close() {
      stop();
      matches.setQuery("", false);
      publish(CLOSED);
    },
    setQuery(query) {
      store.setState({ query });
      void search(false);
    },
    toggleCase() {
      store.setState(({ caseSensitive }) => ({ caseSensitive: !caseSensitive }));
      void search(false);
    },
    next: () => move("next"),
    previous: () => move("previous"),
    retry: () => void search(false),
    outputChanged() {
      const { open, query, phase } = store.getState();
      if (!open || query === "" || phase === "failed") return;
      if (busy) outdated = true;
      else refreshLater();
    },
    dispose: stop,
  };
}

/** The status text of the TerminalSearch board. */
export function searchStatus({ query, phase, total, active }: TerminalSearchState): string {
  if (phase === "failed") return "The search stopped";
  if (query === "") return "";
  if (phase === "searching") return "Searching…";
  if (phase !== "found") return "";
  return total === 0 ? "No results" : `${count(active)} of ${count(total)}`;
}

function count(value: number): string {
  return value.toLocaleString("en-US");
}

import type { InboxEntry, TerminalReference } from "@sigo/terminals/contract";
import { createContext, use, useSyncExternalStore } from "react";

import { paneAttention, paneEntry } from "./pane-status.ts";

// Per-terminal Inbox entry subscription for panes (SIGO-298 deviation 3): all tabs stay mounted
// (ADR-0028), so passing the whole Inbox array as props would re-render every tab panel on any entry
// change. Keeping entries in a workspace store lets each pane subscribe only to its own terminal;
// unchanged panes receive the identical object reference and skip re-rendering.

export interface PaneInboxState {
  /** Inbox entry for this pane's terminal; undefined if the terminal has never reported status. */
  readonly entry: InboxEntry | undefined;
  /** Attention bar data: timestamp when the terminal started waiting for reply, and count of other waiting agents. */
  readonly attention: { since: number | null; others: number } | undefined;
}

const NONE: PaneInboxState = { entry: undefined, attention: undefined };

function referenceKey({ environmentId, coreId, address }: TerminalReference) {
  return JSON.stringify([environmentId, coreId, address]);
}

function sameState(a: PaneInboxState, b: PaneInboxState) {
  return (
    a.entry === b.entry &&
    a.attention?.since === b.attention?.since &&
    a.attention?.others === b.attention?.others
  );
}

/** Workspace Inbox entries keyed per terminal for panes (React-free). */
export class PaneInbox {
  #entries: readonly InboxEntry[] = [];
  #states = new Map<string, PaneInboxState>();
  readonly #listeners = new Set<() => void>();

  subscribe = (listener: () => void): (() => void) => {
    this.#listeners.add(listener);
    return () => {
      this.#listeners.delete(listener);
    };
  };

  /** Applies updated entries: recomputes subscribed terminals and keeps the same state object if unchanged. */
  set(entries: readonly InboxEntry[]): void {
    if (entries === this.#entries) return;
    this.#entries = entries;
    const previous = this.#states;
    this.#states = new Map();
    for (const [key, state] of previous) {
      const [environmentId, coreId, address] = JSON.parse(key) as [string, string, string];
      const next = this.#compute({ environmentId, coreId, address });
      this.#states.set(key, sameState(state, next) ? state : next);
    }
    for (const listener of this.#listeners) listener();
  }

  read(reference: TerminalReference): PaneInboxState {
    if (!reference.address) return NONE;
    const key = referenceKey(reference);
    const known = this.#states.get(key);
    if (known) return known;
    const state = this.#compute(reference);
    this.#states.set(key, state);
    return state;
  }

  #compute(reference: TerminalReference): PaneInboxState {
    const entry = paneEntry(this.#entries, reference);
    if (!entry) return NONE;
    return { entry, attention: paneAttention(this.#entries, reference) };
  }
}

export const PaneInboxContext = createContext<PaneInbox | undefined>(undefined);

const EMPTY = new PaneInbox();

/** Inbox entry for a pane's terminal; re-renders only when this slice changes. */
export function usePaneInbox(reference: TerminalReference): PaneInboxState {
  const inbox = use(PaneInboxContext) ?? EMPTY;
  return useSyncExternalStore(inbox.subscribe, () => inbox.read(reference));
}

import { createKeyedStore } from "@sigo/state";
import { useKeyedStore } from "@sigo/state/react";
import type { InboxEntry, TerminalReference } from "@sigo/terminals/contract";
import { createContext, use } from "react";

import { waitingEntries } from "./pane-status.ts";

// Per-terminal Inbox entry subscription for panes (SIGO-298 deviation 3): all tabs stay mounted
// (ADR-0028), so passing the whole Inbox array as props would re-render every tab panel on any entry
// change. Keeping entries in a workbench store lets each pane subscribe only to its own terminal;
// unchanged panes receive the identical object reference and skip re-rendering.

export interface PaneInboxState {
  /** Inbox entry for this pane's terminal; undefined if the terminal has never reported status. */
  readonly entry: InboxEntry | undefined;
  /** Attention bar data: timestamp when the terminal started waiting for reply, and count of other waiting agents. */
  readonly attention: { since: number | null; others: number } | undefined;
}

const NONE: PaneInboxState = { entry: undefined, attention: undefined };

function referenceKey({ environmentId, coreId, terminalId: address }: TerminalReference) {
  return JSON.stringify([environmentId, coreId, address]);
}

function sameState(a: PaneInboxState, b: PaneInboxState) {
  return (
    a.entry === b.entry &&
    a.attention?.since === b.attention?.since &&
    a.attention?.others === b.attention?.others
  );
}

/** Workbench Inbox entries keyed per terminal for panes (React-free). */
export class PaneInbox {
  #entries: readonly InboxEntry[] = [];
  readonly store = createKeyedStore<string, PaneInboxState>({
    equals: (left, right) => left === right || (!!left && !!right && sameState(left, right)),
  });

  set(entries: readonly InboxEntry[]): void {
    if (entries === this.#entries) return;
    const previous = this.#entries;
    this.#entries = entries;
    const waiting = waitingEntries(entries);
    const waitingKeys = new Set(waiting.map((entry) => referenceKey(entry.reference)));
    const nextKeys = new Set<string>();
    this.store.batch(() => {
      for (const entry of entries) {
        const key = referenceKey(entry.reference);
        if (nextKeys.has(key)) continue;
        nextKeys.add(key);
        const attention =
          entry.group === "attention"
            ? { since: entry.since, others: waiting.length - Number(waitingKeys.has(key)) }
            : undefined;
        this.store.set(key, { entry, attention });
      }
      for (const entry of previous) {
        const key = referenceKey(entry.reference);
        if (!nextKeys.has(key)) this.store.delete(key);
      }
    });
  }

  read(reference: TerminalReference): PaneInboxState {
    if (!reference.terminalId) return NONE;
    return this.store.get(referenceKey(reference)) ?? NONE;
  }
}

export const PaneInboxContext = createContext<PaneInbox | undefined>(undefined);

const emptyInbox = { get: () => undefined, subscribe: () => () => undefined };

/** Inbox entry for a pane's terminal; re-renders only when this slice changes. */
export function usePaneInbox(reference: TerminalReference): PaneInboxState {
  const inbox = use(PaneInboxContext);
  return (
    useKeyedStore(
      inbox?.store ?? emptyInbox,
      reference.terminalId ? referenceKey(reference) : undefined,
      (entry) => entry,
    ) ?? NONE
  );
}

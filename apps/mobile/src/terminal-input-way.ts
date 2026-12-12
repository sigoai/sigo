import { createKeyedStore, type KeyedStore } from "@sigo/state";
import { useKeyedStore, type RemoteAccessScope } from "@sigo/state/react";

import type { TerminalInputPane } from "./storage/terminal-input-storage.ts";
import { terminalInputPane, type TerminalDraftTarget } from "./terminal-drafts.ts";

// Which way of typing a phone terminal pane uses (SIGO-717, decisions 0128 section 3 and 0129 section 5): the
// Message box by default, Direct typing after a manual switch. The choice is remembered per pane, in memory, until
// the pane closes (`forgetClosedPanes`). Automatic switching on the alternate screen and hardware keyboards
// builds on this store in SIGO-719.

export type TerminalInputWay = "messageBox" | "directTyping";

export interface TerminalInputWayStore {
  /** The pane's way of typing; the Message box until the user switches. */
  get(target: TerminalDraftTarget): TerminalInputWay;
  /** Remembers a manual switch for this pane. */
  choose(target: TerminalDraftTarget, way: TerminalInputWay): void;
  /** Drops the pane's choice (pane closed). */
  forget(target: TerminalDraftTarget): void;
  /** Panes in `scope` with a remembered choice. */
  panes(scope: RemoteAccessScope): TerminalInputPane[];
  /** Calls `listener` whenever this pane's way changes. */
  subscribe(target: TerminalDraftTarget, listener: () => void): () => void;
  /** Remembered choices by pane key, for keyed React subscriptions. */
  readonly byPane: Pick<KeyedStore<string, TerminalInputWay>, "get" | "subscribe">;
}

function paneKey(pane: TerminalInputPane): string {
  return JSON.stringify([pane.scope.origin, pane.scope.environmentId, pane.coreId, pane.address]);
}

function keyOf(target: TerminalDraftTarget): string {
  return paneKey(terminalInputPane(target));
}

export function createTerminalInputWayStore(): TerminalInputWayStore {
  const ways = createKeyedStore<string, TerminalInputWay>();
  const panes = new Map<string, TerminalInputPane>();

  return {
    get(target) {
      return ways.get(keyOf(target)) ?? "messageBox";
    },
    choose(target, way) {
      const pane = terminalInputPane(target);
      const key = paneKey(pane);
      panes.set(key, pane);
      ways.set(key, way);
    },
    forget(target) {
      const key = keyOf(target);
      panes.delete(key);
      ways.delete(key);
    },
    panes(scope) {
      return [...panes.values()].filter(
        (pane) =>
          pane.scope.origin === scope.origin && pane.scope.environmentId === scope.environmentId,
      );
    },
    subscribe(target, listener) {
      return ways.subscribe(keyOf(target), () => listener());
    },
    byPane: ways,
  };
}

export const terminalInputWays = createTerminalInputWayStore();

/** The pane's way of typing and a manual switch for it. */
export function useTerminalInputWay(
  target: TerminalDraftTarget,
  store: TerminalInputWayStore = terminalInputWays,
): readonly [TerminalInputWay, (way: TerminalInputWay) => void] {
  const way = useKeyedStore(store.byPane, keyOf(target), (value) => value);
  return [way ?? "messageBox", (next) => store.choose(target, next)];
}

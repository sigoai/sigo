import { createKeyedStore, type KeyedStore } from "@sigo/state";
import type { RemoteAccessScope } from "@sigo/state/react";

import type { TerminalDraftTarget } from "./terminal-drafts.ts";
import {
  inputPaneKey,
  normalizeScope,
  terminalInputPane,
  type TerminalInputPane,
} from "./terminal-pane-key.ts";

// Whether a pane's message box is open (decision 0200). The terminal takes the keyboard itself; the message box is a
// card the user opens above the key bar and closes again. Nothing else opens or closes it. Each pane keeps its choice
// in memory until the pane closes (`forgetClosedPanes`); its draft is stored on its own.

export interface TerminalMessageBoxStore {
  isOpen(target: TerminalDraftTarget): boolean;
  setOpen(target: TerminalDraftTarget, open: boolean): void;
  /** Drops the pane's state (pane closed). */
  forget(target: TerminalDraftTarget): void;
  /** Panes in `scope` (in any written form of its Service origin) whose message box is open. */
  panes(scope: RemoteAccessScope): TerminalInputPane[];
  /** Open panes by pane key, for keyed React subscriptions. */
  readonly byPane: Pick<KeyedStore<string, TerminalInputPane>, "get" | "subscribe">;
}

function keyOf(target: TerminalDraftTarget): string {
  return inputPaneKey(terminalInputPane(target));
}

export function createTerminalMessageBoxStore(): TerminalMessageBoxStore {
  const open = createKeyedStore<string, TerminalInputPane>();
  const keys = new Set<string>();

  function close(target: TerminalDraftTarget) {
    const key = keyOf(target);
    keys.delete(key);
    open.delete(key);
  }

  return {
    isOpen: (target) => open.get(keyOf(target)) !== undefined,
    setOpen(target, next) {
      if (!next) {
        close(target);
        return;
      }
      const key = keyOf(target);
      keys.add(key);
      open.set(key, terminalInputPane(target));
    },
    forget: close,
    panes(scope) {
      const { origin, environmentId } = normalizeScope(scope);
      return [...keys]
        .flatMap((key) => open.get(key) ?? [])
        .filter(
          (pane) => pane.scope.origin === origin && pane.scope.environmentId === environmentId,
        );
    },
    byPane: open,
  };
}

export const terminalMessageBoxes = createTerminalMessageBoxStore();

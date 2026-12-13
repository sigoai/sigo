import { useState } from "react";

import {
  terminalInputStorage,
  type TerminalInputStorage,
} from "./storage/terminal-input-storage.ts";
import type { TerminalDraftAccessPort, TerminalDraftTarget } from "./terminal-drafts.ts";
import { terminalInputPane } from "./terminal-pane-key.ts";

// Per-pane send history of the terminal message box (SIGO-716, decision 0129 §7): the last 50 confirmed sends,
// kept on the device and erased with their Service or Environment scope. A hardware keyboard recalls them with
// Up/Down in an empty message box; the soft keyboard History entry (SIGO-718) reads `entries`.

export interface TerminalHistoryStore {
  /** Confirmed sends for this pane, newest first; empty while the pane's scope is closed. */
  entries(target: TerminalDraftTarget): readonly string[];
  /** Records a send the terminal confirmed; ignored while the pane's scope is closed. */
  record(target: TerminalDraftTarget, text: string): void;
  /** Drops this pane's history (pane closed). */
  forget(target: TerminalDraftTarget): void;
  bindAccess(access: TerminalDraftAccessPort): () => void;
}

export function createTerminalHistoryStore(
  storage: Pick<TerminalInputStorage, "loadHistory" | "appendHistory" | "forgetPane">,
): TerminalHistoryStore {
  let boundAccess: TerminalDraftAccessPort | undefined;
  const open = (target: TerminalDraftTarget) => {
    const pane = terminalInputPane(target);
    return pane.scope.origin !== "" && !boundAccess?.isClosed(pane.scope) ? pane : undefined;
  };

  return {
    entries(target) {
      const pane = open(target);
      if (!pane) return [];
      try {
        return storage.loadHistory(pane);
      } catch {
        // Unreadable device storage offers no history rather than failing the composer.
        return [];
      }
    },
    record(target, text) {
      const pane = open(target);
      if (!pane) return;
      try {
        storage.appendHistory(pane, text);
      } catch {
        // A send that cannot be recorded is still sent; history is a convenience.
      }
    },
    forget(target) {
      try {
        storage.forgetPane(terminalInputPane(target));
      } catch {
        // Retried the next time the closed pane is noticed; scope erasure removes it fail-closed.
      }
    },
    bindAccess(access) {
      boundAccess = access;
      return () => {
        if (boundAccess === access) boundAccess = undefined;
      };
    },
  };
}

export const terminalHistory = createTerminalHistoryStore(terminalInputStorage);

export type HistoryDirection = "previous" | "next";

/** Position in the history while the message box shows a recalled send. */
export interface HistoryRecall {
  readonly index: number;
  readonly text: string;
}

/** Whether Up/Down should walk the history: the box is empty or still shows the recalled send unchanged. */
export function canWalkHistory(draft: string, recall: HistoryRecall | undefined): boolean {
  return draft === "" || (recall !== undefined && draft === recall.text);
}

/**
 * One Up (`previous`) or Down (`next`) step through `entries` (newest first). Returns the new draft and position,
 * or `undefined` when the key does nothing. Down past the newest send empties the box.
 */
export function stepHistory(
  entries: readonly string[],
  draft: string,
  recall: HistoryRecall | undefined,
  direction: HistoryDirection,
): { draft: string; recall: HistoryRecall | undefined } | undefined {
  if (!canWalkHistory(draft, recall)) return undefined;
  const current = recall !== undefined && draft === recall.text ? recall.index : -1;
  const index = direction === "previous" ? current + 1 : current - 1;
  if (index < -1 || (direction === "next" && current === -1)) return undefined;
  if (index === -1) return { draft: "", recall: undefined };
  const text = entries[index];
  if (text === undefined) return undefined;
  return { draft: text, recall: { index, text } };
}

/** Hardware keyboard Up/Down recall for one pane's message box. */
export function useTerminalHistoryRecall(
  target: TerminalDraftTarget,
  draft: string,
  setDraft: (draft: string) => void,
): { enabled: boolean; step: (direction: HistoryDirection) => void } {
  const [recall, setRecall] = useState<HistoryRecall>();
  return {
    enabled: canWalkHistory(draft, recall),
    step(direction) {
      const next = stepHistory(terminalHistory.entries(target), draft, recall, direction);
      if (!next) return;
      setRecall(next.recall);
      setDraft(next.draft);
    },
  };
}

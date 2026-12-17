import type { ConversationEntry } from "@sigo/conversations/contract";
import { startsTurn } from "@sigo/conversations/headless";
import type { InboxEntry } from "@sigo/terminals/contract";

import type { ChatActivity } from "../../ui/index.ts";
import { useNow } from "../workbench/use-now.ts";

// The live row's facts (decisions 0093, 0120): while the agent works, how long the current round has run.

/**
 * When the current round started: the latest message or command that starts a turn, a message sent mid-turn included,
 * so the time counts from what the user last said. Null when it is not loaded or carries no time.
 */
export function roundStart(entries: readonly ConversationEntry[]): number | null {
  const at = entries.findLast(startsTurn)?.at;
  const time = at === undefined ? Number.NaN : Date.parse(at);
  return Number.isNaN(time) ? null : time;
}

/** Ticking elapsed time with tabular steps: `14 s`, `1 m 02 s`, `1 h 03 m`. */
export function elapsedLabel(ms: number): string {
  const seconds = Math.max(0, Math.floor(ms / 1000));
  if (seconds < 60) return `${seconds} s`;
  const minutes = Math.floor(seconds / 60);
  if (minutes < 60) return `${minutes} m ${String(seconds % 60).padStart(2, "0")} s`;
  return `${Math.floor(minutes / 60)} h ${String(minutes % 60).padStart(2, "0")} m`;
}

/** The live row's time while the pane's agent is working and its Chat shows; undefined otherwise. */
export function useChatActivity(
  reported: InboxEntry | undefined,
  entries: readonly ConversationEntry[],
  enabled: boolean,
): ChatActivity | undefined {
  // hc's `since` marks when the agent entered `working`; a message sent since, mid-turn, starts the round over.
  const since = enabled && reported?.state === "in_progress" ? reported.since : null;
  // The label counts seconds, so it needs the per-second clock (the default wakes only at minute boundaries).
  const now = useNow(since != null, "second");
  if (since == null) return undefined;
  // A message not recorded yet leaves the previous round's start, which is older than `since`.
  return { detail: elapsedLabel(now - Math.max(since, roundStart(entries) ?? since)) };
}

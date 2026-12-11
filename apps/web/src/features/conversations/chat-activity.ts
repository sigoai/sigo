import type { ConversationEntry } from "@sigo/conversations/contract";
import { startsTurn } from "@sigo/conversations/headless";
import type { InboxEntry } from "@sigo/terminals/contract";

import type { ChatActivity } from "../../ui/index.ts";
import { useNow } from "../workbench/use-now.ts";

// The running strip's header (decision 0093): while the agent works, how long the turn has run and the output
// tokens it has reported so far. Subagent rows come with subagent support.

/**
 * Output tokens of the current turn: every model message since the turn started, each counted once (a message
 * spans several entries that repeat its count). Null until the agent reports any.
 * shortcut: a turn that started before the loaded page only counts the loaded part; page back to count it all.
 */
export function turnTokens(entries: readonly ConversationEntry[]): number | null {
  const start = entries.findLastIndex(startsTurn) + 1;
  const outputs = new Map<string, number>();
  for (const entry of entries.slice(start)) {
    if ("usage" in entry && entry.usage) outputs.set(entry.usage.message, entry.usage.output);
  }
  if (outputs.size === 0) return null;
  let total = 0;
  for (const output of outputs.values()) total += output;
  return total;
}

/** Ticking elapsed time with tabular steps: `14 s`, `1 m 02 s`, `1 h 03 m`. */
export function elapsedLabel(ms: number): string {
  const seconds = Math.max(0, Math.floor(ms / 1000));
  if (seconds < 60) return `${seconds} s`;
  const minutes = Math.floor(seconds / 60);
  if (minutes < 60) return `${minutes} m ${String(seconds % 60).padStart(2, "0")} s`;
  return `${Math.floor(minutes / 60)} h ${String(minutes % 60).padStart(2, "0")} m`;
}

/** Tokens as the agent reports them, shortened: `980 tokens`, `3.2k tokens`, `1.4M tokens`. */
export function tokensLabel(count: number): string {
  if (count < 1000) return `${count} tokens`;
  if (count < 999_950) return `${(count / 1000).toFixed(1)}k tokens`;
  return `${(count / 1_000_000).toFixed(1)}M tokens`;
}

/** The strip while the pane's agent is working and its Chat shows; undefined otherwise. */
export function useChatActivity(
  reported: InboxEntry | undefined,
  entries: readonly ConversationEntry[],
  enabled: boolean,
): ChatActivity | undefined {
  // shortcut: hc's `since` marks when the agent entered `working`, so the time restarts after a request is answered;
  // count from the turn's first prompt if users read it as the whole turn.
  const since = enabled && reported?.state === "working" ? reported.since : null;
  // The label counts seconds, so it needs the per-second clock (the default wakes only at minute boundaries).
  const now = useNow(since != null, "second");
  if (since == null) return undefined;
  const tokens = turnTokens(entries);
  const elapsed = elapsedLabel(now - since);
  return { detail: tokens == null ? elapsed : `${elapsed} · ${tokensLabel(tokens)}` };
}

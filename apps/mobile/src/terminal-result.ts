// What the person said about the result of a turn on the Changes page, for the chat that has the same card (rule T20).
import { createStore } from "@sigo/state";
import { useStore } from "@sigo/state/react";
import type { InboxEntry } from "@sigo/terminals/contract";

import { terminalViewKey } from "./storage/preferences-storage.ts";
import { visitChat } from "./terminal-chat-visit.ts";

/** `change`: the chat opens its message field, to say what should be different. */
export type ResultVerdict = "good" | "change";

/** The last one only: it matters on the way back to the chat. */
const judged = createStore<{ readonly turn: string; readonly verdict: ResultVerdict } | undefined>(
  () => undefined,
);

const turnOf = ({ reference, turn }: InboxEntry) => `${terminalViewKey(reference)}\n${turn}`;

export function judgeResult(entry: InboxEntry, verdict: ResultVerdict): void {
  if (verdict === "change") visitChat(entry.reference);
  judged.setState({ turn: turnOf(entry), verdict }, true);
}

export function useResultVerdict(entry: InboxEntry | undefined): ResultVerdict | undefined {
  const last = useStore(judged, (value) => value);
  return entry && last?.turn === turnOf(entry) ? last.verdict : undefined;
}

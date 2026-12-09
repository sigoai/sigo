import type { ConversationEntry } from "@sigo/conversations/contract";

import type { ChatEntry } from "../../ui/index.ts";

/** Maps conversation entries to the Chat view's presentation shape, keeping the source id as the key. */
export function toChatEntries(entries: readonly ConversationEntry[]): ChatEntry[] {
  return entries.map((entry) =>
    entry.kind === "user"
      ? { kind: "user", id: entry.id, text: entry.text }
      : { kind: "agent", id: entry.id, spans: [entry.text] },
  );
}

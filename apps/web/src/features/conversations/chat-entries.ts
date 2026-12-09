import type { ConversationEntry } from "@sigo/conversations/contract";

import type { ChatEntry } from "../../ui/index.ts";

/** Maps conversation entries to the Chat view's presentation shape, keeping the source id as the key. */
export function toChatEntries(entries: readonly ConversationEntry[]): ChatEntry[] {
  return entries.map((entry): ChatEntry => {
    switch (entry.kind) {
      case "user":
        return { kind: "user", id: entry.id, text: entry.text };
      case "assistant":
        return { kind: "markdown", id: entry.id, text: entry.text };
      case "compaction":
        return { kind: "compaction", id: entry.id, text: entry.text, time: clockTime(entry.at) };
    }
  });
}

/** `HH:MM` in local time for a transcript timestamp; undefined when absent or unparseable. */
function clockTime(at: string | undefined): string | undefined {
  const date = at ? new Date(at) : undefined;
  if (!date || Number.isNaN(date.getTime())) return undefined;
  return date.toLocaleTimeString("en-US", { hour: "2-digit", minute: "2-digit", hour12: false });
}

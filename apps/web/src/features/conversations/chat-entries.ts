import type { ConversationEntry } from "@sigo/conversations/contract";

import type { ChatEntry, ChatTool } from "../../ui/index.ts";
import { thinkingRow, toolRow, type ToolResult } from "./chat-tools.ts";

/**
 * Maps conversation entries to the Chat view's presentation shape, keeping the source id as the key. Consecutive
 * tool calls and thinking share one block of rows; each call takes its result from wherever it arrived.
 */
export function toChatEntries(entries: readonly ConversationEntry[]): ChatEntry[] {
  const results = new Map<string, ToolResult>();
  for (const entry of entries)
    if (entry.kind === "tool_result") results.set(entry.toolUseId, entry);
  // A call with no result is still running, unless the user has spoken since or the agent moved to another
  // conversation: then the turn ended without it.
  const lastUser = entries.findLastIndex(
    (entry) => entry.kind === "user" || entry.kind === "new_conversation",
  );

  const chat: ChatEntry[] = [];
  let tools: ChatTool[] | undefined;
  entries.forEach((entry, index) => {
    if (entry.kind === "tool_result") return;
    // Claude writes thinking blocks whose text is omitted; with nothing to open they get no row (decision 0100).
    if (entry.kind === "thinking" && entry.text.trim() === "") return;
    if (entry.kind === "tool_call" || entry.kind === "thinking") {
      if (!tools) {
        tools = [];
        chat.push({ kind: "tools", id: entry.id, tools });
      }
      tools.push(
        entry.kind === "tool_call"
          ? toolRow(entry, results.get(entry.toolUseId), index < lastUser)
          : thinkingRow(entry),
      );
      return;
    }
    tools = undefined;
    chat.push(messageEntry(entry));
  });
  return chat;
}

function messageEntry(
  entry: Extract<
    ConversationEntry,
    { kind: "user" | "assistant" | "compaction" | "new_conversation" }
  >,
): ChatEntry {
  switch (entry.kind) {
    case "user":
      return { kind: "user", id: entry.id, text: entry.text };
    case "assistant":
      return { kind: "markdown", id: entry.id, text: entry.text };
    case "compaction":
      return { kind: "compaction", id: entry.id, text: entry.text, time: clockTime(entry.at) };
    case "new_conversation":
      return {
        kind: "separator",
        id: entry.id,
        label: "New conversation",
        time: clockTime(entry.at),
      };
  }
}

/** `HH:MM` in local time for a transcript timestamp; undefined when absent or unparseable. */
function clockTime(at: string | undefined): string | undefined {
  const date = at ? new Date(at) : undefined;
  if (!date || Number.isNaN(date.getTime())) return undefined;
  return date.toLocaleTimeString("en-US", { hour: "2-digit", minute: "2-digit", hour12: false });
}

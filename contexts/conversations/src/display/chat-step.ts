import type { ConversationEntry } from "../contract.ts";
import { startsTurn } from "./chat-entries.ts";

type ToolCall = Extract<ConversationEntry, { kind: "tool_call" }>;

const fileName = (path: string) => path.split("/").findLast((part) => part !== "") ?? path;

/** What one call in flight is doing, in a few words: its own description, or the verb and what it acts on. */
function describe(call: ToolCall): string {
  switch (call.tool) {
    case "command":
      return call.description ?? `Running ${call.text.split("\n")[0]?.trim() || call.name}`;
    case "file":
      return `Reading ${fileName(call.file ?? call.text)}`;
    case "edit":
      return `Editing ${fileName(call.file ?? call.text)}`;
    case "search":
      return `Searching for "${call.text}"`;
    case "agent":
      return call.text || "Running a subagent";
    case "other":
      return `Using ${call.name}`;
  }
}

/**
 * The live row's text, as the Claude app words it (decisions 0117, 0120): the latest call in flight in the current
 * round, else `Thinking`. A subagent's own calls do not count; its call names its task. The task in progress is not
 * repeated here: the task board shows it.
 */
export function chatStep(all: readonly ConversationEntry[]): string {
  const turn = all.slice(all.findLastIndex(startsTurn) + 1);
  const ended = new Set(
    turn.flatMap((entry) => (entry.kind === "tool_result" ? [entry.toolUseId] : [])),
  );
  const latest = turn.findLast(
    (entry): entry is ToolCall =>
      entry.kind === "tool_call" && entry.parent === undefined && !ended.has(entry.toolUseId),
  );
  return latest ? describe(latest) : "Thinking";
}

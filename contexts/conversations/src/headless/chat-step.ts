import type { ConversationEntry } from "../contract.ts";
import { startsTurn } from "./chat-entries.ts";
import { applyPlan, currentTask } from "./chat-plan.ts";
import type { ChatPlanTask } from "./chat-view-types.ts";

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
 * The working line's text (decision 0113): the one tool call in flight in the current turn; when several run or none
 * does, the task in progress; otherwise `Working`. A subagent's own calls do not count; its call names its task.
 */
export function chatStep(all: readonly ConversationEntry[]): string {
  const turn = all.slice(all.findLastIndex(startsTurn) + 1);
  const ended = new Set(
    turn.flatMap((entry) => (entry.kind === "tool_result" ? [entry.toolUseId] : [])),
  );
  const running = turn.filter(
    (entry): entry is ToolCall =>
      entry.kind === "tool_call" && entry.parent === undefined && !ended.has(entry.toolUseId),
  );
  const [only] = running;
  if (only && running.length === 1) return describe(only);
  const plan = new Map<string, ChatPlanTask>();
  for (const entry of all) {
    if (entry.kind === "plan") applyPlan(plan, entry);
    else if (entry.kind === "new_conversation") plan.clear();
  }
  return currentTask(plan.values()) ?? "Working";
}

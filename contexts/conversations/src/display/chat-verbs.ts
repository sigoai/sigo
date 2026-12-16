import type { ToolCall } from "./chat-tools.ts";
import type { ChatTool } from "./chat-view-types.ts";

// How a call and a thought say what they did (decision 0151), as the Claude app words them.

type Status = NonNullable<ChatTool["status"]>;

/** `12s`, `1m 5s`, `2m`, `1h 5m`, as the Claude app words a thought's length; undefined under half a second. */
export function thoughtFor(ms: number | undefined): string | undefined {
  const seconds = Math.round((ms ?? 0) / 1000);
  if (seconds <= 0) return undefined;
  if (seconds < 60) return `${seconds}s`;
  const minutes = Math.floor(seconds / 60);
  if (minutes < 60) return seconds % 60 > 0 ? `${minutes}m ${seconds % 60}s` : `${minutes}m`;
  return minutes % 60 > 0
    ? `${Math.floor(minutes / 60)}h ${minutes % 60}m`
    : `${Math.floor(minutes / 60)}h`;
}

/**
 * A call's verb: the plain form while it waits for the user's approval, the -ing form while it runs and the past tense
 * once it settles (decision 0151).
 */
const VERBS: Partial<Record<ToolCall["tool"] | "write", readonly [string, string, string]>> = {
  command: ["Run", "Running", "Ran"],
  file: ["Read", "Reading", "Read"],
  edit: ["Edit", "Editing", "Edited"],
  write: ["Write", "Writing", "Wrote"],
  search: ["Search", "Searching", "Searched"],
};

/** What a call does, as a verb for its status; undefined for subagents and other tools, which keep their own name. */
export function callVerb(call: ToolCall, status: Status | "asked"): string | undefined {
  const verbs = VERBS[call.tool === "edit" && call.creates ? "write" : call.tool];
  return verbs?.[status === "asked" ? 0 : status === "running" ? 1 : 2];
}

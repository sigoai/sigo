import { useEffect, useState } from "react";

import type {
  ChatEntry,
  ChatSubagent,
  ChatSubagentStatus,
  ChatTool,
} from "../display/chat-view-types.ts";

/** A background subagent, or a command or monitor started in the background (decision 0121). */
export type ChatBackgroundItem =
  | { readonly id: string; readonly agent: ChatSubagent }
  | { readonly id: string; readonly tool: ChatTool };

/** Every background item in the entries, a finished turn's folded steps included, in the order they started. */
export function chatBackgroundItems(entries: readonly ChatEntry[]): ChatBackgroundItem[] {
  return entries.flatMap((entry): ChatBackgroundItem[] => {
    if (entry.kind === "work") return chatBackgroundItems(entry.entries);
    if (entry.kind === "subagent")
      return entry.agent.background ? [{ id: entry.id, agent: entry.agent }] : [];
    if (entry.kind === "tools")
      return entry.tools.filter((tool) => tool.background).map((tool) => ({ id: tool.id, tool }));
    return [];
  });
}

export function chatBackgroundStatus(item: ChatBackgroundItem): ChatSubagentStatus {
  return "agent" in item ? item.agent.status : (item.tool.status ?? "running");
}

const LEAVE_MS = 4000;

/**
 * The background items the strip shows: every running one, and each one seen running here that ended since, until it
 * leaves (finished or stopped, after a few seconds) or is dismissed (failed). Work that had ended before this thread
 * saw it run is history, so it never shows.
 */
export function useChatBackground(entries: readonly ChatEntry[]): {
  readonly items: readonly ChatBackgroundItem[];
  readonly dismiss: (id: string) => void;
} {
  const all = chatBackgroundItems(entries);
  const running = all
    .filter((item) => chatBackgroundStatus(item) === "running")
    .map(({ id }) => id);
  const [seen, setSeen] = useState<ReadonlySet<string>>(() => new Set(running));
  const [gone, setGone] = useState<ReadonlySet<string>>(new Set());
  if (running.some((id) => !seen.has(id))) setSeen(new Set([...seen, ...running]));
  const items = all.filter(
    (item) => chatBackgroundStatus(item) === "running" || (seen.has(item.id) && !gone.has(item.id)),
  );
  const leaving = items
    .filter(
      (item) =>
        chatBackgroundStatus(item) === "done" || chatBackgroundStatus(item) === "interrupted",
    )
    .map(({ id }) => id)
    .join("\n");
  useEffect(() => {
    if (!leaving) return;
    const timer = setTimeout(
      () => setGone((before) => new Set([...before, ...leaving.split("\n")])),
      LEAVE_MS,
    );
    return () => clearTimeout(timer);
  }, [leaving]);
  return {
    items,
    dismiss: (id: string) => setGone((before) => new Set(before).add(id)),
  };
}

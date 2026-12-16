import type { ChatEntry } from "@sigo/conversations/headless";
import { useState } from "react";

import { ChatTaskList } from "./chat-task-board.tsx";
import { CHAT_TOOL_ROW_ACTION, CHAT_TOOL_ROW_CLASS, ChatRowChevron } from "./chat-tool-row.tsx";
import { cn } from "./lib/utils.ts";

/**
 * The agent's plan as a turn left it (decision 0117): one line like a tool group, "Completed 2 of 4 tasks", that opens
 * to the tasks. While the turn runs the line also names the task in progress.
 */
export function ChatPlanRow({ entry }: { entry: Extract<ChatEntry, { kind: "plan" }> }) {
  const [expanded, setExpanded] = useState(false);
  return (
    <div className="flex flex-col gap-1">
      <button
        type="button"
        aria-expanded={expanded}
        onClick={() => setExpanded(!expanded)}
        className={cn(CHAT_TOOL_ROW_CLASS, CHAT_TOOL_ROW_ACTION, expanded && "text-fg-muted")}
      >
        <span className="min-w-0 shrink-0 truncate">{entry.label}</span>
        {entry.current !== undefined && <span className="min-w-0 truncate">{entry.current}</span>}
        <ChatRowChevron open={expanded} />
      </button>
      {expanded && <ChatTaskList tasks={entry.tasks} className="ml-3 pr-2" />}
    </div>
  );
}

import type { ChatEntry } from "@sigo/conversations/headless";
import { ChevronRight, CircleCheck } from "lucide-react";
import { useState } from "react";

import { ChatTaskList } from "./chat-task-board.tsx";
import { CHAT_TOOL_ROW_CLASS } from "./chat-tool-row.tsx";
import { cn } from "./lib/utils.ts";

/**
 * The agent's plan as a turn left it (decision 0113): one line like a tool group, "Completed 2 of 4 tasks", that opens
 * to the tasks. While the turn runs the line also names the task in progress.
 */
export function ChatPlanRow({ entry }: { entry: Extract<ChatEntry, { kind: "plan" }> }) {
  const [expanded, setExpanded] = useState(false);
  return (
    <div className="flex flex-col gap-0.5">
      <button
        type="button"
        aria-expanded={expanded}
        onClick={() => setExpanded(!expanded)}
        className={cn(
          CHAT_TOOL_ROW_CLASS,
          "cursor-pointer hover:bg-fill-hover focus-visible:ring-2 focus-visible:ring-line-focus focus-visible:outline-none",
          expanded ? "bg-fill-hover" : "bg-transparent",
        )}
      >
        <ChevronRight
          aria-hidden="true"
          strokeWidth={2}
          className={cn("size-2.5 flex-none text-fg-subtle", expanded && "rotate-90")}
        />
        <CircleCheck
          aria-hidden="true"
          strokeWidth={1.75}
          className="size-3.25 flex-none text-fg-subtle"
        />
        <span className="min-w-0 shrink-0 truncate text-fg-muted">{entry.label}</span>
        {entry.current !== undefined && (
          <span className={cn("min-w-0 truncate", expanded ? "text-fg-muted" : "text-fg-subtle")}>
            {entry.current}
          </span>
        )}
      </button>
      {expanded && <ChatTaskList tasks={entry.tasks} className="ml-6.5 pr-2" />}
    </div>
  );
}

import { chatToolGroupSummary } from "@sigo/conversations/headless";
import { useState } from "react";

import {
  CHAT_TOOL_ROW_ACTION,
  CHAT_TOOL_ROW_CLASS,
  ChatRowChevron,
  ChatToolRow,
  type ChatTool,
  type ChatToolOpen,
  type RenderToolLines,
} from "./chat-tool-row.tsx";
import { cn } from "./lib/utils.ts";
import { Spinner } from "./spinner.tsx";

/**
 * Two or more tool calls in a row as one line (ChatToolGroup board, decision 0101), live and finished alike: words first,
 * then a spinner while a call runs and the chevron (decision 0148); open, the calls list underneath as ordinary tool rows.
 */
export function ChatToolGroup({
  tools,
  renderLines,
  onOpen,
  defaultExpanded = false,
}: {
  tools: readonly ChatTool[];
  renderLines?: RenderToolLines | undefined;
  onOpen?: ((open: ChatToolOpen) => void) | undefined;
  defaultExpanded?: boolean | undefined;
}) {
  // Kept across appends: the thread keys a group by its first call, so one the user opened stays open.
  const [expanded, setExpanded] = useState(defaultExpanded);
  const { label, current, currentIsCommand, outcome } = chatToolGroupSummary(tools);
  return (
    <div className="flex flex-col gap-1">
      <button
        type="button"
        aria-expanded={expanded}
        onClick={() => setExpanded(!expanded)}
        className={cn(CHAT_TOOL_ROW_CLASS, CHAT_TOOL_ROW_ACTION, expanded && "text-fg-muted")}
      >
        <span className="min-w-0 shrink-0 truncate">{label}</span>
        {current !== undefined && (
          <span className={cn("min-w-0 truncate", currentIsCommand && "font-mono")}>{current}</span>
        )}
        {/* `(1 failed)` or `(1 stopped)` after the counts (decision 0150). */}
        {outcome && (
          <span className={cn("flex-none", outcome.includes("failed") && "text-danger")}>
            {outcome}
          </span>
        )}
        {current !== undefined && <Spinner className="size-3 flex-none" />}
        <ChatRowChevron open={expanded} />
        {current !== undefined && <span className="sr-only">, running</span>}
      </button>
      {expanded && (
        <div role="group" aria-label={label} className="ml-3 flex flex-col gap-1">
          {tools.map((tool) => (
            <ChatToolRow key={tool.id} tool={tool} renderLines={renderLines} onOpen={onOpen} />
          ))}
        </div>
      )}
    </div>
  );
}

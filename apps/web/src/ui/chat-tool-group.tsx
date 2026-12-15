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

/** Kinds a group counts, in the order its line names them (decision 0101). Thinking is never counted. */
const COUNTED = [
  { kind: "command", verb: "ran", one: "command", many: "commands" },
  { kind: "file", verb: "read", one: "file", many: "files" },
  { kind: "edit", verb: "edited", one: "file", many: "files" },
  { kind: "search", verb: "searched for", one: "pattern", many: "patterns" },
  { kind: "other", verb: "used", one: "tool", many: "tools" },
] as const;

const count = (n: number, one: string, many: string) => `${n} ${n === 1 ? one : many}`;

interface ChatToolGroupSummary {
  /** What ran, counted by kind: "Ran 3 commands, read 1 file". */
  readonly label: string;
  /** The call running now, named after the counts while the group is live. */
  readonly current?: string | undefined;
  readonly currentIsCommand: boolean;
  readonly failed: number;
  readonly interrupted: number;
}

/** The folded line of a run of tool calls: finished calls by kind, the running call, failures (decision 0101). */
export function chatToolGroupSummary(tools: readonly ChatTool[]): ChatToolGroupSummary {
  const finished = tools.filter(
    ({ kind, status }) => kind !== "thinking" && status !== "running" && status !== "interrupted",
  );
  const parts: string[] = COUNTED.flatMap(({ kind, verb, one, many }) => {
    const n = finished.filter((tool) => tool.kind === kind).length;
    return n === 0 ? [] : [`${verb} ${count(n, one, many)}`];
  });
  const running = tools.filter(({ status }) => status === "running");
  const first = running[0];
  if (parts.length === 0) {
    if (tools.every(({ kind }) => kind === "thinking"))
      parts.push(`thought ${count(tools.length, "time", "times")}`);
    else if (first) parts.push(`running ${count(running.length, "tool", "tools")}`);
    else parts.push(count(tools.length, "tool call", "tool calls"));
  }
  const label = parts.join(", ");
  return {
    label: label.charAt(0).toUpperCase() + label.slice(1),
    // A command reads by itself; other calls need their subject ("Read" alone says nothing).
    current:
      first &&
      (first.kind === "command"
        ? first.label
        : [first.label, first.summary].filter(Boolean).join(" ")),
    currentIsCommand: first?.kind === "command",
    failed: tools.filter(({ status }) => status === "failed").length,
    interrupted: tools.filter(({ status }) => status === "interrupted").length,
  };
}

/**
 * Two or more tool calls in a row as one line (ChatToolGroup board, decision 0101), live and finished alike: words first,
 * then a spinner while a call runs and the chevron (decision 0146); open, the calls list underneath as ordinary tool rows.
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
  const { label, current, currentIsCommand, failed, interrupted } = chatToolGroupSummary(tools);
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
        {failed > 0 && <span className="flex-none text-danger">· {failed} failed</span>}
        {interrupted > 0 && <span className="flex-none">· {interrupted} interrupted</span>}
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

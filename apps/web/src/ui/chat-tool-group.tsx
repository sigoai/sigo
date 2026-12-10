import { ChevronRight, Layers } from "lucide-react";
import { useState } from "react";

import {
  CHAT_TOOL_ROW_CLASS,
  ChatToolRow,
  type ChatTool,
  type ChatToolOpen,
  type RenderToolLines,
} from "./chat-tool-row.tsx";
import { cn } from "./lib/utils.ts";
import { Spinner } from "./spinner.tsx";
import { statusTone } from "./status-badge.tsx";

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
 * Two or more tool calls in a row as one line (ChatToolGroup board, decision 0101), live and finished alike. Status sits
 * on the icon as on a tool row (decision 0098); open, the calls list underneath as ordinary tool rows.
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
        {current === undefined ? (
          <Layers
            aria-hidden="true"
            strokeWidth={1.75}
            className={cn("size-3.25 flex-none", failed > 0 ? "text-danger" : "text-fg-muted")}
          />
        ) : (
          <Spinner className={cn("size-3.25 flex-none", statusTone("active"))} />
        )}
        <span className="min-w-0 shrink-0 truncate text-fg">{label}</span>
        {current !== undefined && (
          // On an open row's fill-hover, fg-subtle is too faint in dark (WCAG 1.4.3); fg-muted keeps it legible.
          <span
            className={cn(
              "min-w-0 truncate",
              currentIsCommand && "font-mono",
              expanded ? "text-fg-muted" : "text-fg-subtle",
            )}
          >
            {current}
          </span>
        )}
        {failed > 0 && (
          // Danger on an open line's fill-hover reads 4.46:1 in light; open, the failed row below carries the danger.
          <span className={cn("flex-none", expanded ? "text-fg-muted" : "text-danger")}>
            · {failed} failed
          </span>
        )}
        {interrupted > 0 && (
          <span className={cn("flex-none", expanded ? "text-fg-muted" : "text-fg-subtle")}>
            · {interrupted} interrupted
          </span>
        )}
        {current !== undefined && <span className="sr-only">, running</span>}
      </button>
      {expanded && (
        <div role="group" aria-label={label} className="ml-4.5 flex flex-col gap-0.5">
          {tools.map((tool) => (
            <ChatToolRow key={tool.id} tool={tool} renderLines={renderLines} onOpen={onOpen} />
          ))}
        </div>
      )}
    </div>
  );
}

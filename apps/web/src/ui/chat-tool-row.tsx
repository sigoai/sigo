import { Braces, ChevronRight, Clock, File, Pencil, Search, SquareTerminal } from "lucide-react";
import { useState } from "react";
import type * as React from "react";

import { cn } from "./lib/utils.ts";
import { statusTone } from "./status-badge.tsx";

// One tool call in the Chat stream (decisions 0030, 0088): a 28px row that expands in place to a quiet body.

type ChatToolKind = "command" | "file" | "edit" | "search" | "thinking" | "other";
type ChatToolStatus = "running" | "done" | "failed" | "interrupted";

/** A run of text in a tool body line; `match` underlines a search hit, `caption` is a sans group heading. */
interface ChatToolSpan {
  text: string;
  tone?: "plain" | "comment" | "danger" | "match" | "caption" | "key" | "operator" | "string";
}

/** One line of a tool body's code surface, with optional number and diff-sign columns. */
interface ChatToolLine {
  /** Number column; an empty string keeps the column without a number. */
  num?: string | undefined;
  sign?: "+" | "-" | " " | undefined;
  /** Diff hunk header row. */
  hunk?: boolean | undefined;
  parts: readonly ChatToolSpan[];
}

interface ChatToolBlock {
  /** Accessible name of the code surface, such as `Command output`. */
  label: string;
  lines: readonly ChatToolLine[];
  /** Lines the tool produced in all, when more than `lines` holds; names the `Show all` action. */
  total?: number | undefined;
  /** Text of the `Show all` action when the count would mislead, such as for search matches. */
  showAllLabel?: string | undefined;
  /** File the lines come from: the caller may colour them (`renderLines`). */
  path?: string | undefined;
  /** Footer facts; `lead` is red when the tool failed. */
  lead?: string | undefined;
  rest?: string | undefined;
}

/** Tool call row data; the caller maps it from the conversation. */
interface ChatTool {
  id: string;
  kind: ChatToolKind;
  label: string;
  /** One-line result summary after the label; failed and interrupted rows end with the reason. */
  summary?: string | undefined;
  /** Dot at the row end; omitted for finished thinking, which reports no result. */
  status?: ChatToolStatus | undefined;
  /** `+N −M` on an edit row. */
  counts?: { added: number; removed: number } | undefined;
  /** Thinking body: paragraphs of prose. */
  thoughts?: readonly string[] | undefined;
  /** Every other body: one code surface with a footer. */
  block?: ChatToolBlock | undefined;
  defaultExpanded?: boolean | undefined;
}

/** Colours the lines of a file excerpt; returns undefined to draw them plain. */
type RenderToolLines = (lines: readonly ChatToolLine[], path: string) => React.ReactNode;

const TOOL_ICONS = {
  command: SquareTerminal,
  file: File,
  edit: Pencil,
  search: Search,
  thinking: Clock,
  other: Braces,
} as const;

const STATUS_TEXT = {
  running: ", running",
  done: ", done",
  failed: ", failed",
  interrupted: ", interrupted",
} as const;

/** Lines a body shows before `Show all` (decision 0088). */
const BODY_LINES = 12;

function ChatToolRow({
  tool,
  renderLines,
}: {
  tool: ChatTool;
  renderLines?: RenderToolLines | undefined;
}) {
  const [expanded, setExpanded] = useState(tool.defaultExpanded ?? false);
  const Icon = TOOL_ICONS[tool.kind];
  const expandable = (tool.thoughts?.length ?? 0) > 0 || tool.block !== undefined;
  const content = (
    <>
      <ChevronRight
        aria-hidden="true"
        strokeWidth={2}
        className={cn(
          "size-2.5 flex-none text-fg-subtle",
          expanded && "rotate-90",
          !expandable && "invisible",
        )}
      />
      <Icon aria-hidden="true" strokeWidth={1.75} className="size-3.25 flex-none text-fg-muted" />
      <span
        className={cn(
          "min-w-0 shrink-0 truncate text-fg",
          tool.kind === "command" && "max-w-1/2 font-mono",
        )}
      >
        {tool.label}
      </span>
      {/* On an open row's fill-hover, fg-subtle reads 4.45:1 in dark (WCAG 1.4.3); fg-muted keeps it legible. */}
      <span
        className={cn("min-w-0 flex-1 truncate", expanded ? "text-fg-muted" : "text-fg-subtle")}
      >
        {tool.summary}
      </span>
      {tool.counts && (
        <span className="flex flex-none gap-1.5 font-mono text-caption">
          <span className="text-fg-diff-added">+{tool.counts.added}</span>
          <span className="text-fg-diff-removed">{`−${tool.counts.removed}`}</span>
        </span>
      )}
      {tool.status && <ToolDot status={tool.status} />}
      {tool.status && <span className="sr-only">{STATUS_TEXT[tool.status]}</span>}
    </>
  );
  const rowClass =
    "flex h-7 w-full items-center gap-2 rounded-row border-0 px-2 text-left text-label text-fg-muted";
  return (
    <div className="flex flex-col gap-1">
      {expandable ? (
        <button
          type="button"
          aria-expanded={expanded}
          onClick={() => setExpanded(!expanded)}
          className={cn(
            rowClass,
            "cursor-pointer hover:bg-fill-hover focus-visible:ring-2 focus-visible:ring-line-focus focus-visible:outline-none",
            expanded ? "bg-fill-hover" : "bg-transparent",
          )}
        >
          {content}
        </button>
      ) : (
        <div className={rowClass}>{content}</div>
      )}
      {expanded && tool.thoughts && tool.thoughts.length > 0 && (
        <div className="ml-6.5 flex flex-col gap-1.5 py-0.5 pl-3 text-body-sm text-fg-muted shadow-[inset_1px_0_0_var(--line-hair)]">
          {tool.thoughts.map((thought, index) => (
            // oxlint-disable-next-line react/no-array-index-key -- Paragraphs of one finished thought never reorder.
            <p key={index} className="m-0 whitespace-pre-wrap">
              {thought}
            </p>
          ))}
        </div>
      )}
      {expanded && tool.block && (
        <ToolBlock block={tool.block} failed={tool.status === "failed"} renderLines={renderLines} />
      )}
    </div>
  );
}

function ToolDot({ status }: { status: ChatToolStatus }) {
  if (status === "interrupted") {
    // A hollow idle ring reads as "did not finish" without alarm (decision 0088).
    return (
      <span
        aria-hidden="true"
        className="size-1.5 flex-none rounded-capsule text-status-idle shadow-[inset_0_0_0_1.5px_currentColor]"
      />
    );
  }
  return (
    <span
      aria-hidden="true"
      className={cn(
        "size-1.5 flex-none rounded-capsule bg-current",
        status === "failed" ? "text-danger" : statusTone(status === "running" ? "active" : "done"),
      )}
    />
  );
}

function ToolBlock({
  block,
  failed,
  renderLines,
}: {
  block: ChatToolBlock;
  failed: boolean;
  renderLines: RenderToolLines | undefined;
}) {
  const [all, setAll] = useState(false);
  const cut = !all && block.lines.length > BODY_LINES;
  const lines = cut ? block.lines.slice(0, BODY_LINES) : block.lines;
  const coloured = block.path && renderLines ? renderLines(lines, block.path) : undefined;
  const hasFooter = block.lead || block.rest || cut;
  return (
    <>
      <div
        role="region"
        aria-label={block.label}
        // Long lines scroll sideways, so the surface takes keyboard focus.
        tabIndex={0}
        className="ml-6.5 overflow-x-auto rounded-row bg-fill-faint font-mono text-body-sm text-fg-muted shadow-[inset_0_0_0_0.5px_var(--line-hair)] focus-visible:ring-2 focus-visible:ring-line-focus focus-visible:outline-none"
      >
        <div className="w-max min-w-full py-1.5">{coloured ?? <ChatToolLines lines={lines} />}</div>
      </div>
      {hasFooter && (
        <div className="ml-6.5 flex items-center gap-2 text-caption text-fg-subtle">
          <span className="min-w-0 flex-1">
            {block.lead && <span className={cn(failed && "text-danger")}>{block.lead}</span>}
            {block.rest}
          </span>
          {cut && (
            <button
              type="button"
              onClick={() => setAll(true)}
              className="h-5.5 cursor-pointer rounded-capsule border-0 bg-transparent px-2 text-caption font-medium text-accent focus-visible:ring-2 focus-visible:ring-line-focus focus-visible:outline-none"
            >
              {block.showAllLabel ?? `Show all ${block.total ?? block.lines.length} lines`}
            </button>
          )}
        </div>
      )}
    </>
  );
}

const SPAN_TONES = {
  plain: "",
  comment: "text-syntax-comment",
  danger: "text-danger",
  match: "font-medium text-fg shadow-[inset_0_-1.5px_0_var(--accent)]",
  caption: "font-sans text-caption text-fg-muted",
  key: "text-syntax-attribute",
  operator: "text-syntax-operator",
  string: "text-syntax-string",
} as const;

/**
 * Lines of a tool body. `tokens`, when given, replaces each line's text with coloured nodes (for file excerpts the
 * caller highlights).
 */
function ChatToolLines({
  lines,
  tokens,
}: {
  lines: readonly ChatToolLine[];
  tokens?: readonly React.ReactNode[] | undefined;
}) {
  return lines.map((line, index) => (
    <div
      // oxlint-disable-next-line react/no-array-index-key -- A body's lines are a fixed snapshot of one result.
      key={index}
      className={cn(
        "flex min-h-4.5 pr-3 whitespace-pre",
        line.num === undefined && "pl-3",
        line.sign === "+" && "bg-fill-diff-added",
        line.sign === "-" && "bg-fill-diff-removed",
        line.hunk && "bg-fill-segment",
      )}
    >
      {line.num !== undefined && (
        // fg-muted, not the board's fg-subtle: that reads 4.45:1 on fill-faint in dark (WCAG 1.4.3).
        <span aria-hidden="true" className="w-11 flex-none pr-2.5 text-right text-fg-muted">
          {line.num}
        </span>
      )}
      {line.sign !== undefined && (
        <span
          aria-hidden="true"
          className={cn(
            "w-3.5 flex-none",
            line.sign === "+" && "text-fg-diff-added",
            line.sign === "-" && "text-fg-diff-removed",
          )}
        >
          {line.sign === " " ? "" : line.sign}
        </span>
      )}
      {tokens?.[index] ??
        line.parts.map((part, partIndex) => (
          // oxlint-disable-next-line react/no-array-index-key -- Runs of one fixed line never reorder.
          <span key={partIndex} className={SPAN_TONES[part.tone ?? "plain"]}>
            {part.text}
          </span>
        ))}
    </div>
  ));
}

export { ChatToolLines, ChatToolRow };
export type { ChatTool, ChatToolBlock, ChatToolLine, ChatToolSpan, RenderToolLines };

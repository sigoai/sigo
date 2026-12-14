import type {
  ChatTool,
  ChatToolBlock,
  ChatToolLine,
  ChatToolOpen,
  ChatToolSpan,
} from "@sigo/conversations/headless";
import { Braces, ChevronRight, Clock, File, Pencil, Search, SquareTerminal } from "lucide-react";
import { useState } from "react";
import type * as React from "react";

import { thinScrollPointer } from "./lib/thin-scroll.ts";
import { cn } from "./lib/utils.ts";
import { Spinner } from "./spinner.tsx";
import { statusTone } from "./status-badge.tsx";

// One tool call in the Chat stream (decisions 0030, 0088): a 28px row that expands in place to a quiet body.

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
/** Lines a closed edit shows from its first change (decision 0119). */
const PREVIEW_LINES = 6;

/** A diff's first lines from its first change, without hunk headers, and how many it leaves out. */
function diffPreview(lines: readonly ChatToolLine[]) {
  const body = lines.filter((line) => !line.hunk);
  const first = body.findIndex((line) => line.sign === "+" || line.sign === "-");
  if (first < 0) return undefined;
  const shown = body.slice(first, first + PREVIEW_LINES);
  return { shown, more: body.length - shown.length };
}

/** The 28px line a tool row and a tool group share (decisions 0030, 0101). */
const CHAT_TOOL_ROW_CLASS =
  "flex h-7 w-full items-center gap-2 rounded-row border-0 px-2 text-left text-label text-fg-muted";

function ChatToolRow({
  tool,
  renderLines,
  onOpen,
}: {
  tool: ChatTool;
  renderLines?: RenderToolLines | undefined;
  /** Opens the block's file in the file peek (`Open file` / `Open diff`). */
  onOpen?: ((open: ChatToolOpen) => void) | undefined;
}) {
  const [expanded, setExpanded] = useState(tool.defaultExpanded ?? false);
  const Icon = TOOL_ICONS[tool.kind];
  const expandable = (tool.thoughts?.length ?? 0) > 0 || tool.block !== undefined;
  // A closed edit that went through shows its first changed lines; the rest opens in place (decision 0119).
  const preview =
    !expanded && tool.kind === "edit" && tool.status === "done" && tool.block
      ? diffPreview(tool.block.lines)
      : undefined;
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
      {/* Status sits on the kind icon, where the eye starts (decision 0098): a spinner while running, danger when it
          failed; done and interrupted stay plain because the summary already ends with the result or the reason. */}
      {tool.status === "running" ? (
        <Spinner className={cn("size-3.25 flex-none", statusTone("active"))} />
      ) : (
        <Icon
          aria-hidden="true"
          strokeWidth={1.75}
          className={cn(
            "size-3.25 flex-none",
            tool.status === "failed" ? "text-danger" : "text-fg-muted",
          )}
        />
      )}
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
      {tool.status && <span className="sr-only">{STATUS_TEXT[tool.status]}</span>}
    </>
  );
  return (
    <div className="flex flex-col gap-1">
      {expandable ? (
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
          {content}
        </button>
      ) : (
        <div className={CHAT_TOOL_ROW_CLASS}>{content}</div>
      )}
      {preview && tool.block && (
        <div
          role="region"
          aria-label={`${tool.block.label}, first ${preview.shown.length} lines`}
          className="ml-6.5 overflow-hidden rounded-row bg-fill-faint font-mono text-body-sm text-fg-muted shadow-[inset_0_0_0_0.5px_var(--line-hair)]"
        >
          <div className={cn("pt-1.5", preview.more === 0 && "pb-1.5")}>
            {(tool.block.path && renderLines?.(preview.shown, tool.block.path)) ?? (
              <ChatToolLines lines={preview.shown} />
            )}
          </div>
          {preview.more > 0 && (
            <button
              type="button"
              onClick={() => setExpanded(true)}
              className="mt-1.5 h-6.5 w-full cursor-pointer border-0 bg-transparent pr-3 pl-14.5 text-left font-sans text-caption text-fg-subtle shadow-[inset_0_1px_0_var(--line-hair)] hover:text-fg-muted focus-visible:ring-2 focus-visible:ring-line-focus focus-visible:outline-none focus-visible:ring-inset"
            >
              {`Show ${preview.more} more ${preview.more === 1 ? "line" : "lines"}`}
            </button>
          )}
        </div>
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
        <ChatToolBody
          block={tool.block}
          failed={tool.status === "failed"}
          renderLines={renderLines}
          onOpen={onOpen}
        />
      )}
    </div>
  );
}

/** An open tool row's body: one code surface and its footer (decision 0088); the background strip opens to it too. */
function ChatToolBody({
  block,
  failed,
  renderLines,
  onOpen,
}: {
  block: ChatToolBlock;
  failed: boolean;
  renderLines: RenderToolLines | undefined;
  onOpen: ((open: ChatToolOpen) => void) | undefined;
}) {
  const [all, setAll] = useState(false);
  const cut = !all && block.lines.length > BODY_LINES;
  const lines = cut ? block.lines.slice(0, BODY_LINES) : block.lines;
  const coloured = block.path && renderLines ? renderLines(lines, block.path) : undefined;
  // One accent action (decision 0088): opening the file beats showing more of it here.
  const open = onOpen && block.open;
  const hasFooter = block.lead || block.rest || cut || open;
  return (
    <>
      <div
        role="region"
        aria-label={block.label}
        // Long lines scroll sideways, so the surface takes keyboard focus.
        tabIndex={0}
        {...thinScrollPointer}
        className="thin-scroll ml-6.5 overflow-x-auto rounded-row bg-fill-faint font-mono text-body-sm text-fg-muted shadow-[inset_0_0_0_0.5px_var(--line-hair)] focus-visible:ring-2 focus-visible:ring-line-focus focus-visible:outline-none"
      >
        <div className="w-max min-w-full py-1.5">{coloured ?? <ChatToolLines lines={lines} />}</div>
      </div>
      {hasFooter && (
        <div className="ml-6.5 flex items-center gap-2 text-caption text-fg-subtle">
          <span className="min-w-0 flex-1">
            {block.lead && <span className={cn(failed && "text-danger")}>{block.lead}</span>}
            {block.rest}
          </span>
          {open ? (
            <button type="button" onClick={() => onOpen(open)} className={FOOTER_ACTION}>
              {open.diff ? "Open diff" : "Open file"}
            </button>
          ) : (
            cut && (
              <button type="button" onClick={() => setAll(true)} className={FOOTER_ACTION}>
                {block.showAllLabel ?? `Show all ${block.total ?? block.lines.length} lines`}
              </button>
            )
          )}
        </div>
      )}
    </>
  );
}

const FOOTER_ACTION =
  "h-5.5 cursor-pointer rounded-capsule border-0 bg-transparent px-2 text-caption font-medium text-accent focus-visible:ring-2 focus-visible:ring-line-focus focus-visible:outline-none";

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

export { CHAT_TOOL_ROW_CLASS, ChatToolBody, ChatToolLines, ChatToolRow };
export type { ChatTool, ChatToolBlock, ChatToolLine, ChatToolOpen, ChatToolSpan, RenderToolLines };

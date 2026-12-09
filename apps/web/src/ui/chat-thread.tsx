import { ArrowDown, ArrowUp, ChevronRight, Clock, FileText, SquareTerminal } from "lucide-react";
import { useLayoutEffect, useRef, useState } from "react";
import type * as React from "react";

import { ChatSkeleton, ChatStatusNotice } from "./chat-thread-status.tsx";
import { cn } from "./lib/utils.ts";
import { RequestCard, type RequestCardProps } from "./request-card.tsx";

// Presentation shape for the chat view: describes only what the UI renders; callers map it from conversation logs (ADR-0012 data layer) or fixtures.

/** Body text span: strings are plain text; `{ code }` is inline code (monospace, subtle background, `accent` text). */
type ChatSpan = string | { code: string };

/** Tool call row: command (monospace), file read, or thinking (renders only "Thinking · N s", decision 0030). */
interface ChatTool {
  id: string;
  kind: "command" | "file" | "thinking";
  label: string;
  /** One-line result summary; absent for thinking. */
  summary?: string;
  /** Completed: draws a `status-done` dot at the end. */
  done?: boolean;
  /** Raw text shown when expanded; when absent, expanding only flips the chevron. */
  detail?: string;
}

type ChatEntry =
  /** Separator at conversation switches (`/clear`, resume), e.g., "New chat · 10:12". */
  | { kind: "separator"; id: string; label: string; time: string }
  | { kind: "user"; id: string; text: string }
  | { kind: "agent"; id: string; spans: readonly ChatSpan[] }
  /** Agent prose as Markdown source, drawn by the caller's `renderMarkdown` (plain text without it). */
  | { kind: "markdown"; id: string; text: string }
  /** Context compaction boundary (decision 0089): collapsed divider that expands to the kept summary. */
  | { kind: "compaction"; id: string; text: string; time?: string | undefined }
  | { kind: "tools"; id: string; tools: readonly ChatTool[] }
  /** List of completed items reported by the agent (ticket id + title). */
  | {
      kind: "checklist";
      id: string;
      title: string;
      items: readonly { id: string; label: string }[];
    };

/** What the thread shows in place of the message list (decision 0091); `open` is the conversation itself. */
type ChatStatus = "open" | "loading" | "notStarted" | "unavailable" | "error";

/** Data for the Request card; callbacks are supplied by ChatThread's `onKey` / `onTerminal`. */
type ChatRequest = Omit<RequestCardProps, "onKey" | "onTerminal">;

interface ChatThreadProps {
  entries: readonly ChatEntry[];
  /** Replaces the message list while the conversation loads, has not started, or cannot be shown (default `open`). */
  status?: ChatStatus | undefined;
  /** Body line of the `unavailable` / `error` message, such as the reason; each status has a default. */
  statusDetail?: string | undefined;
  /** `error` state's `Try again`; the button is hidden without it. */
  onRetry?: (() => void) | undefined;
  /** Request card when the terminal is blocked, pinned above the composer; `requestMode` is determined by whether `options` are present. */
  request?: ChatRequest | undefined;
  /** Send text from the composer (trimmed, non-empty). Sending takes control and writes to the same terminal (decisions 0012, 0032). Omit for a read-only thread: no composer is shown. */
  onSend?: ((text: string) => void) | undefined;
  /** Renders `markdown` entries and compaction summaries; this library stays below the Markdown stack. */
  renderMarkdown?: ((text: string) => React.ReactNode) | undefined;
  /** Key or option pressed on the Request card. */
  onKey: (key: string) => void;
  /** Request card "Handle in terminal" action: switches back to the terminal view. */
  onTerminal: () => void;
  /** When embedded inside PaneCard, omit its own `surface-card` background to follow the card. */
  bare?: boolean;
  className?: string;
}

/**
 * Desktop chat view (ChatThread design board, decisions 0028-0033): messages stick to the bottom, tool calls collapse to one line,
 * and a Request card is pinned above the composer while the terminal waits for your reply. Presentational only: does not read conversation logs or write to the terminal directly; everything goes through callbacks.
 */
function ChatThread({
  entries,
  status = "open",
  statusDetail,
  onRetry,
  request,
  onSend,
  renderMarkdown,
  onKey,
  onTerminal,
  bare = false,
  className,
}: ChatThreadProps) {
  return (
    <div
      data-slot="chat-thread"
      className={cn(
        "flex h-full min-h-0 flex-col font-sans text-fg",
        !bare && "bg-surface-card",
        className,
      )}
    >
      {status === "open" ? (
        <ChatMessageList entries={entries} renderMarkdown={renderMarkdown} />
      ) : status === "loading" ? (
        <ChatSkeleton />
      ) : (
        <ChatStatusNotice
          status={status}
          detail={statusDetail}
          onRetry={onRetry}
          onTerminal={onTerminal}
        />
      )}
      {/* Nobody types into, or answers for, a conversation they cannot see. */}
      {status !== "unavailable" && status !== "error" && (
        <>
          {request && (
            <RequestCard {...request} onKey={onKey} onTerminal={onTerminal} className="mx-3" />
          )}
          {onSend && <ChatComposer onSend={onSend} />}
        </>
      )}
    </div>
  );
}

/** How far from the bottom still counts as reading the latest entries. */
const FOLLOW_SLACK = 16;

/**
 * Messages pinned to the bottom (decision 0091): new entries follow automatically at the bottom; scrolled up, the
 * list stays put and a capsule counts what arrived below.
 */
function ChatMessageList({
  entries,
  renderMarkdown,
}: {
  entries: readonly ChatEntry[];
  renderMarkdown: ChatThreadProps["renderMarkdown"];
}) {
  const listRef = useRef<HTMLDivElement>(null);
  const [following, setFollowing] = useState(true);
  // The last entry the user had seen when they scrolled up; counting from it ignores pages loaded above.
  const [seenId, setSeenId] = useState<string | undefined>();
  const lastId = entries.at(-1)?.id;
  const unseen = following
    ? 0
    : entries.length - 1 - entries.findIndex((entry) => entry.id === seenId);

  useLayoutEffect(() => {
    const list = listRef.current;
    if (following && list) list.scrollTop = list.scrollHeight;
  }, [following, lastId]);

  function onScroll() {
    const list = listRef.current;
    if (!list) return;
    const atBottom = list.scrollHeight - list.scrollTop - list.clientHeight <= FOLLOW_SLACK;
    if (atBottom === following) return;
    setFollowing(atBottom);
    if (!atBottom) setSeenId(lastId);
  }

  function jumpToLatest() {
    const list = listRef.current;
    if (list) list.scrollTop = list.scrollHeight;
    setFollowing(true);
  }

  return (
    <div className="relative flex min-h-0 flex-1 flex-col">
      <div
        ref={listRef}
        data-slot="chat-thread-list"
        onScroll={onScroll}
        className="flex min-h-0 flex-1 flex-col overflow-auto px-5 pt-4 pb-3.5"
      >
        {/* mt-auto pins messages to the bottom while still allowing scrolling to the top when content overflows. */}
        <div className="mt-auto flex flex-col gap-3.5 text-body leading-5">
          {entries.map((entry) => (
            <ChatEntryView key={entry.id} entry={entry} renderMarkdown={renderMarkdown} />
          ))}
        </div>
      </div>
      {unseen > 0 && (
        <button
          type="button"
          onClick={jumpToLatest}
          className="absolute bottom-2.5 left-1/2 flex h-7 -translate-x-1/2 cursor-pointer items-center gap-1.5 rounded-capsule border-0 bg-surface-popover pr-3 pl-2.5 text-label font-medium whitespace-nowrap text-fg shadow-overlay ring-[0.5px] ring-line-hair focus-visible:ring-2 focus-visible:ring-line-focus focus-visible:outline-none"
        >
          <ArrowDown aria-hidden="true" className="size-3" strokeWidth={1.8} />
          {unseen === 1 ? "1 new message" : `${unseen} new messages`}
        </button>
      )}
    </div>
  );
}

function ChatEntryView({
  entry,
  renderMarkdown,
}: {
  entry: ChatEntry;
  renderMarkdown: ChatThreadProps["renderMarkdown"];
}) {
  switch (entry.kind) {
    case "separator":
      return (
        <div
          role="separator"
          aria-label={entry.label}
          className="flex items-center gap-2.5 text-caption text-fg-subtle"
        >
          <span className="h-px flex-1 bg-line-hair" />
          <span>
            {entry.label} · {entry.time}
          </span>
          <span className="h-px flex-1 bg-line-hair" />
        </div>
      );
    case "user":
      return (
        <div className="max-w-[78%] self-end rounded-bubble bg-fill-regular px-3.5 py-2">
          {entry.text}
        </div>
      );
    case "agent":
      return (
        <p className="m-0 text-fg">
          {entry.spans.map((span, index) =>
            typeof span === "string" ? (
              span
            ) : (
              <code
                // Spans lack stable ids: an entire message is appended chunk by chunk (decision 0033) with no middle insertions, so order is identity.
                // oxlint-disable-next-line react/no-array-index-key -- spans are appended in order, so index is identity
                key={index}
                className="rounded-inner bg-fill-regular px-1.5 py-px font-mono text-label text-accent"
              >
                {span.code}
              </code>
            ),
          )}
        </p>
      );
    case "markdown":
      return <MarkdownBlock text={entry.text} renderMarkdown={renderMarkdown} />;
    case "compaction":
      return <CompactionBoundary entry={entry} renderMarkdown={renderMarkdown} />;
    case "tools":
      return (
        <div className="flex flex-col gap-0.5">
          {entry.tools.map((tool) => (
            <ChatToolRow key={tool.id} tool={tool} />
          ))}
        </div>
      );
    case "checklist":
      return (
        <div className="flex flex-col gap-1.5">
          <p className="m-0 text-fg">{entry.title}</p>
          <ul className="m-0 flex list-none flex-col gap-0.5 p-0 text-label">
            {entry.items.map((item) => (
              <li key={item.id} className="flex items-center gap-2">
                <span aria-hidden="true" className="size-1.5 rounded-capsule bg-status-done" />
                <span className="w-16 font-mono text-fg-muted">{item.id}</span>
                <span className="text-fg-muted">{item.label}</span>
              </li>
            ))}
          </ul>
        </div>
      );
  }
}

function MarkdownBlock({
  text,
  renderMarkdown,
}: {
  text: string;
  renderMarkdown: ChatThreadProps["renderMarkdown"];
}) {
  return renderMarkdown ? (
    <div className="min-w-0">{renderMarkdown(text)}</div>
  ) : (
    <p className="m-0 whitespace-pre-wrap">{text}</p>
  );
}

function CompactionBoundary({
  entry,
  renderMarkdown,
}: {
  entry: Extract<ChatEntry, { kind: "compaction" }>;
  renderMarkdown: ChatThreadProps["renderMarkdown"];
}) {
  const [expanded, setExpanded] = useState(false);
  return (
    <div className="flex flex-col gap-2">
      <button
        type="button"
        aria-expanded={expanded}
        onClick={() => setExpanded(!expanded)}
        className="flex w-full cursor-pointer items-center gap-2.5 rounded-row border-0 bg-transparent p-0 text-caption text-fg-subtle focus-visible:ring-2 focus-visible:ring-line-focus focus-visible:outline-none"
      >
        <span aria-hidden="true" className="h-px flex-1 bg-line-hair" />
        <span className="flex items-center gap-1">
          {entry.time ? `Context compacted · ${entry.time}` : "Context compacted"}
          <ChevronRight
            aria-hidden="true"
            strokeWidth={2}
            className={cn("size-2.25", expanded && "rotate-90")}
          />
        </span>
        <span aria-hidden="true" className="h-px flex-1 bg-line-hair" />
      </button>
      {expanded && (
        <section
          aria-label="Summary kept after compaction"
          className="rounded-row bg-fill-faint px-3 py-2 text-body-sm text-fg-muted"
        >
          <MarkdownBlock text={entry.text} renderMarkdown={renderMarkdown} />
        </section>
      )}
    </div>
  );
}

const TOOL_ICONS = { command: SquareTerminal, file: FileText, thinking: Clock } as const;

function ChatToolRow({ tool }: { tool: ChatTool }) {
  const [expanded, setExpanded] = useState(false);
  const Icon = TOOL_ICONS[tool.kind];
  return (
    <>
      <button
        type="button"
        aria-expanded={expanded}
        onClick={() => setExpanded(!expanded)}
        className="flex h-7 w-full items-center gap-2 rounded-row px-2 text-left text-label text-fg-muted hover:bg-fill-hover focus-visible:ring-2 focus-visible:ring-line-focus focus-visible:outline-none"
      >
        <ChevronRight
          aria-hidden="true"
          className={cn("size-2.5 flex-none text-fg-subtle", expanded && "rotate-90")}
        />
        <Icon aria-hidden="true" className="size-3.25 flex-none" />
        <span className={cn("flex-none text-fg", tool.kind === "command" && "font-mono")}>
          {tool.label}
        </span>
        <span className="min-w-0 flex-1 truncate text-fg-subtle">{tool.summary}</span>
        {tool.done && (
          <>
            <span
              aria-hidden="true"
              className="size-1.5 flex-none rounded-capsule bg-status-done"
            />
            <span className="sr-only">, done</span>
          </>
        )}
      </button>
      {expanded && tool.detail && (
        <pre className="m-0 ml-7 overflow-auto font-mono text-label whitespace-pre-wrap text-fg-muted">
          {tool.detail}
        </pre>
      )}
    </>
  );
}

/** Composer (decision 0032): Enter sends, Shift+Enter inserts a newline; Enter during IME composition only commits candidates without sending. */
function ChatComposer({ onSend }: { onSend: (text: string) => void }) {
  const [draft, setDraft] = useState("");
  function send() {
    const text = draft.trim();
    if (!text) return;
    onSend(text);
    setDraft("");
  }
  function onKeyDown(event: React.KeyboardEvent<HTMLTextAreaElement>) {
    if (event.key !== "Enter" || event.shiftKey || event.nativeEvent.isComposing) return;
    event.preventDefault();
    send();
  }
  return (
    <div className="mx-3 mt-2.5 mb-3 flex flex-col gap-1.5">
      <div
        data-slot="chat-composer-capsule"
        className="box-border flex min-h-11 items-center gap-2 rounded-capsule bg-surface-popover py-1 pr-1 pl-4 shadow-rest ring-[0.5px] ring-line-hair"
      >
        <label className="flex min-w-0 flex-1">
          <span className="sr-only">Message claude</span>
          <textarea
            rows={1}
            value={draft}
            onChange={(event) => setDraft(event.target.value)}
            onKeyDown={onKeyDown}
            placeholder="Message claude; sending takes control"
            className="field-sizing-content max-h-32 min-h-5 flex-1 resize-none border-0 bg-transparent text-body leading-5 text-fg outline-none placeholder:text-fg-subtle"
          />
        </label>
        <button
          type="button"
          aria-label="Send"
          onClick={send}
          className="grid size-9 flex-none cursor-pointer place-items-center rounded-capsule border-0 bg-fill-primary text-fg-on-primary transition-colors outline-none hover:bg-fill-primary/90 focus-visible:ring-2 focus-visible:ring-line-focus focus-visible:ring-offset-2 focus-visible:ring-offset-surface-popover"
        >
          <ArrowUp aria-hidden="true" className="size-3.75" strokeWidth={1.9} />
        </button>
      </div>
      <span className="px-4 text-caption text-fg-subtle">
        ⏎ Send · ⇧⏎ New line · Input goes to the same terminal
      </span>
    </div>
  );
}

export { ChatThread };
export type { ChatEntry, ChatRequest, ChatSpan, ChatThreadProps, ChatTool };

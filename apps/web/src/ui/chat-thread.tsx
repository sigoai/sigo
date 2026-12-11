import type { ChatEntry, ChatSpan } from "@sigo/conversations/headless";
import {
  ArrowDown,
  ChevronRight,
  CircleCheck,
  CircleStop,
  Copy,
  Slash,
  SquareTerminal,
  TriangleAlert,
} from "lucide-react";
import { useLayoutEffect, useRef, useState } from "react";
import type * as React from "react";

import { ChatChangesRow } from "./chat-changes-row.tsx";
import { ChatComposer, type ChatComposerOptions } from "./chat-composer.tsx";
import { ChatPlanRow } from "./chat-plan-row.tsx";
import { ChatSubagentGroup, chatNoticeAnchor } from "./chat-subagent-group.tsx";
import { ChatTaskBoard } from "./chat-task-board.tsx";
import { ChatSkeleton, ChatStatusNotice } from "./chat-thread-status.tsx";
import { ChatToolGroup } from "./chat-tool-group.tsx";
import { ChatToolRow, type ChatToolOpen, type RenderToolLines } from "./chat-tool-row.tsx";
import { ChatWorkingLine } from "./chat-working-line.tsx";
import { cn } from "./lib/utils.ts";
import { AnimatePresence, m, presence } from "./motion/index.ts";
import { RequestCard, type RequestCardProps } from "./request-card.tsx";
import { Spinner } from "./spinner.tsx";
import { statusTone } from "./status-badge.tsx";

// Presentation shape for the chat view: describes only what the UI renders; callers map it from conversation logs (ADR-0012 data layer) or fixtures.

/** What the thread shows in place of the message list (decision 0091); `open` is the conversation itself. */
type ChatStatus = "open" | "loading" | "notStarted" | "unavailable" | "error";

/** Data for the Request card; callbacks are supplied by ChatThread's `onKey` / `onTerminal`. */
type ChatRequest = Omit<RequestCardProps, "onKey" | "onTerminal">;

/** The working line (decisions 0093, 0117): what the agent is doing now, then elapsed time and tokens. */
interface ChatActivity {
  /** Such as `Editing request-card.tsx` (headless `chatStep`); `Working` when absent. */
  step?: string | undefined;
  /** Such as `1m 02s · 3.2k tokens`. */
  detail: string;
}

interface ChatThreadProps {
  entries: readonly ChatEntry[];
  /** Replaces the message list while the conversation loads, has not started, or cannot be shown (default `open`). */
  status?: ChatStatus | undefined;
  /** Body line of the `unavailable` / `error` message, such as the reason; each status has a default. */
  statusDetail?: string | undefined;
  /** `error` state's `Try again`; the button is hidden without it. */
  onRetry?: (() => void) | undefined;
  /** The request when the terminal is blocked, inside the composer (so not on a read-only thread); `options` pick its mode. */
  request?: ChatRequest | undefined;
  /** Send text from the composer (trimmed, non-empty). Sending takes control and writes to the same terminal (decisions 0012, 0032). Omit for a read-only thread: no composer is shown. */
  /** While the agent works: the working line above the composer (decisions 0093, 0117). */
  activity?: ChatActivity | undefined;
  /**
   * The id of the plan whose task board is folded, so the fold lasts until that plan's turn ends (decision 0117). The
   * pane keeps it so it lasts across view switches; without `onTasksFolded` the thread keeps it itself.
   */
  tasksFolded?: string | undefined;
  onTasksFolded?: ((plan: string | undefined) => void) | undefined;
  /** Sends a composer message; resolving `false` (not sent) puts the text back unless something new was typed. */
  onSend?: ((text: string) => void | Promise<boolean>) | undefined;
  /** Renders `markdown` entries and compaction summaries; this library stays below the Markdown stack. */
  renderMarkdown?: ((text: string) => React.ReactNode) | undefined;
  /** Colours the lines of a file excerpt in an expanded tool row; they are drawn plain without it. */
  renderToolLines?: RenderToolLines | undefined;
  /** The composer's `@` files, images and `/` commands; each is left out without its callback. */
  composer?: ChatComposerOptions | undefined;
  /** Earlier messages are on their way: a row at the top says so (ADR-0012 pagination). */
  loadingOlder?: boolean | undefined;
  /** Asks for earlier messages when the list is scrolled near its top; absent once everything is shown. */
  onLoadOlder?: (() => void) | undefined;
  /** Opens a tool row's file in the file peek; without it, file and edit footers have no `Open` action. */
  onOpenFile?: ((open: ChatToolOpen) => void) | undefined;
  /** Copies a message's text from its hover actions; messages have no Copy without it. */
  onCopy?: ((text: string) => void) | undefined;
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
  activity,
  tasksFolded,
  onTasksFolded,
  onSend,
  renderMarkdown,
  renderToolLines,
  onOpenFile,
  onCopy,
  composer,
  loadingOlder,
  onLoadOlder,
  onKey,
  onTerminal,
  bare = false,
  className,
}: ChatThreadProps) {
  // Counts the user's own sends: each one brings the list back to the latest (decision 0091 only bars moving on its own).
  const [sends, setSends] = useState(0);
  const [ownFolded, setOwnFolded] = useState<string>();
  const foldPlan = onTasksFolded ?? setOwnFolded;
  // Messages sent while the agent works show at once, dimmed, until its transcript records them (decision 0117).
  const [queue, setQueue] = useState<readonly Queued[]>([]);
  const waiting = (message: Queued) => usersAfter(entries, message.after) < message.place;
  const queued = queue.filter(waiting).map((message): ChatEntry => ({
    kind: "user",
    id: `queued-${message.id}`,
    text: message.text,
    queued: true,
  }));
  // The running turn's plan leaves the stream for the board above the composer (decision 0117).
  const last = entries.at(-1);
  const plan = last?.kind === "plan" && last.running ? last : undefined;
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
        <ChatMessageList
          entries={[...(plan ? entries.slice(0, -1) : entries), ...queued]}
          sends={sends}
          loadingOlder={loadingOlder}
          onLoadOlder={onLoadOlder}
          renderMarkdown={renderMarkdown}
          renderToolLines={renderToolLines}
          onOpenFile={onOpenFile}
          onCopy={onCopy}
        />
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
        // Shares the reading column with the messages (decision 0096).
        <div className="mx-auto flex w-full max-w-180 flex-col">
          {/* The board rises in with the plan and leaves the same way when the turn ends (decision 0117). */}
          <AnimatePresence initial={false}>
            {plan && status === "open" && (
              <m.div key="tasks" {...presence.rise}>
                <ChatTaskBoard
                  // A question opening or closing resets what the user chose while it was open.
                  key={request ? "asking" : "working"}
                  plan={plan}
                  folded={(onTasksFolded ? tasksFolded : ownFolded) === plan.id}
                  onFold={(folded) => foldPlan(folded ? plan.id : undefined)}
                  asking={request !== undefined}
                />
              </m.div>
            )}
          </AnimatePresence>
          {activity && (
            <ChatWorkingLine
              step={activity.step ?? "Working"}
              detail={activity.detail}
              agents={entries.flatMap((entry) =>
                entry.kind === "subagent" && entry.agent.status === "running"
                  ? [{ id: entry.id, agent: entry.agent }]
                  : [],
              )}
            />
          )}
          {onSend && (
            <ChatComposer
              onSend={(text) => {
                setSends((count) => count + 1);
                const sent = onSend(text);
                if (!activity) return sent;
                const id = sends;
                const ahead = queue.filter(waiting);
                setQueue([
                  ...ahead,
                  {
                    id,
                    text,
                    after: entries.findLast((entry) => entry.kind === "user")?.id,
                    place: ahead.length + 1,
                  },
                ]);
                // A message that did not go out goes back to the field instead (ChatComposer).
                void sent?.then((ok) => {
                  if (!ok) setQueue((all) => all.filter((message) => message.id !== id));
                });
                return sent;
              }}
              onTerminal={onTerminal}
              {...composer}
              // The request sits in the composer, and the field waits until it is answered (decision 0117).
              question={
                request && (
                  <RequestCard
                    key={request.question}
                    {...request}
                    onKey={onKey}
                    onTerminal={onTerminal}
                  />
                )
              }
              refused={
                request && !request.settled
                  ? request.options
                    ? "Pick an option to continue"
                    : "Answer in the terminal to continue"
                  : undefined
              }
            />
          )}
        </div>
      )}
    </div>
  );
}

/**
 * A message sent while the agent worked: it is in the transcript once `place` user messages follow `after`, the last
 * user message when it was sent (counting from there ignores earlier pages loaded above).
 */
interface Queued {
  readonly id: number;
  readonly text: string;
  readonly after: string | undefined;
  readonly place: number;
}

function usersAfter(entries: readonly ChatEntry[], after: string | undefined): number {
  const from = after === undefined ? 0 : entries.findIndex((entry) => entry.id === after) + 1;
  return entries.slice(from).filter((entry) => entry.kind === "user").length;
}

/** How far from the bottom still counts as reading the latest entries. */
const FOLLOW_SLACK = 16;
/** How close to the top earlier messages are asked for, so they are usually in before the user gets there. */
const OLDER_SLACK = 320;

/**
 * Messages pinned to the bottom (decision 0091): new entries follow automatically at the bottom; scrolled up, the
 * list stays put and a capsule counts what arrived below.
 */
type EntryRenderers = Pick<
  ChatThreadProps,
  "renderMarkdown" | "renderToolLines" | "onOpenFile" | "onCopy"
>;

function ChatMessageList({
  entries,
  sends = 0,
  loadingOlder = false,
  onLoadOlder,
  ...renderers
}: {
  entries: readonly ChatEntry[];
  sends?: number;
  loadingOlder?: boolean | undefined;
  onLoadOlder?: (() => void) | undefined;
} & EntryRenderers) {
  const listRef = useRef<HTMLDivElement>(null);
  const [following, setFollowing] = useState(true);
  const [followedSends, setFollowedSends] = useState(sends);
  if (sends !== followedSends) {
    setFollowedSends(sends);
    setFollowing(true);
  }
  // The last entry the user had seen when they scrolled up; counting from it ignores pages loaded above.
  const [seenId, setSeenId] = useState<string | undefined>();
  const [pointerInside, setPointerInside] = useState(false);
  const lastId = entries.at(-1)?.id;
  const unseen = following
    ? 0
    : entries.length - 1 - entries.findIndex((entry) => entry.id === seenId);

  useLayoutEffect(() => {
    const list = listRef.current;
    if (following && list) list.scrollTop = list.scrollHeight;
  }, [following, lastId]);

  // Content that appears above (an earlier page, the loading row) moves the list down by its height, so what the
  // user was reading stays where it was. The browser's own scroll anchoring is off: not every engine has it.
  const firstId = entries[0]?.id;
  const above = useRef<{ firstId: string | undefined; loadingOlder: boolean; height: number }>(
    undefined,
  );
  useLayoutEffect(() => {
    const list = listRef.current;
    if (!list) return;
    const before = above.current;
    if (before && (before.firstId !== firstId || before.loadingOlder !== loadingOlder))
      list.scrollTop += list.scrollHeight - before.height;
    above.current = { firstId, loadingOlder, height: list.scrollHeight };
  });

  function onScroll() {
    const list = listRef.current;
    if (!list) return;
    if (list.scrollTop <= OLDER_SLACK) onLoadOlder?.();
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
        role="region"
        aria-label="Conversation"
        data-slot="chat-thread-list"
        // The scrollbar shows while the pointer is over the list or it is scrolled back, as the terminal's does
        // (styles.css `.thin-scroll`). Attributes, not `:hover`: Chromium repaints a styled scrollbar only on them.
        data-pointer-inside={pointerInside ? "" : undefined}
        data-scrolled-back={following ? undefined : ""}
        // The list scrolls even when nothing in it can take focus, so keyboard users reach it directly.
        tabIndex={0}
        onScroll={onScroll}
        onPointerEnter={() => setPointerInside(true)}
        onPointerLeave={() => setPointerInside(false)}
        className="chat-scroll thin-scroll flex min-h-0 flex-1 flex-col overflow-auto [overflow-anchor:none] focus-visible:ring-2 focus-visible:ring-line-focus focus-visible:outline-none focus-visible:ring-inset"
      >
        {/* mt-auto pins messages to the bottom while still allowing scrolling to the top when content overflows.
            The list scrolls edge to edge; its content is one centred column, at most 720 with gutters (decision 0096). */}
        <div className="mx-auto mt-auto box-border flex w-full max-w-180 flex-col gap-3.5 px-5 pt-4 pb-3.5 text-body-lg leading-5.5">
          {loadingOlder && (
            <div
              role="status"
              className="flex h-6 shrink-0 items-center justify-center gap-1.5 text-caption text-fg-subtle"
            >
              <Spinner className="size-3" />
              Loading earlier messages
            </div>
          )}
          {entries.map((entry) => (
            <ChatEntryView key={entry.id} entry={entry} {...renderers} />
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
  renderToolLines,
  onOpenFile,
  onCopy,
}: { entry: ChatEntry } & EntryRenderers) {
  switch (entry.kind) {
    case "separator":
      return (
        <div
          role="separator"
          aria-label={entry.label}
          className="flex items-center gap-2.5 text-caption text-fg-subtle"
        >
          <span className="h-px flex-1 bg-line-hair" />
          <span>{entry.time ? `${entry.label} · ${entry.time}` : entry.label}</span>
          <span className="h-px flex-1 bg-line-hair" />
        </div>
      );
    case "user":
      // Sent while the agent works and not in its transcript yet: dimmed, nothing to act on (decision 0117). The
      // board's 55% opacity reads 3.7:1 (WCAG 1.4.3), so a fainter bubble and fg-muted text dim it instead.
      return entry.queued ? (
        <div className="max-w-[78%] self-end rounded-bubble bg-fill-faint px-3.5 py-2 text-fg-muted">
          <span className="block text-caption">Queued</span>
          {entry.text}
        </div>
      ) : (
        <div className="group flex max-w-[78%] flex-col items-end gap-1 self-end">
          <div className="rounded-bubble bg-fill-regular px-3.5 py-2">{entry.text}</div>
          <MessageActions text={entry.text} time={entry.time} onCopy={onCopy} side="end" />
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
      return !entry.answer ? (
        <MarkdownBlock text={entry.text} renderMarkdown={renderMarkdown} />
      ) : (
        <div className="group flex flex-col gap-1">
          <MarkdownBlock text={entry.text} renderMarkdown={renderMarkdown} />
          <MessageActions text={entry.text} time={entry.time} onCopy={onCopy} side="start" />
        </div>
      );
    case "work":
      return (
        <WorkFold
          entry={entry}
          renderMarkdown={renderMarkdown}
          renderToolLines={renderToolLines}
          onOpenFile={onOpenFile}
        />
      );
    case "compaction":
      return <CompactionBoundary entry={entry} renderMarkdown={renderMarkdown} />;
    case "notice":
      return <NoticeRow entry={entry} />;
    case "subagent":
      return <ChatSubagentGroup id={entry.id} agent={entry.agent} />;
    case "command":
      return <CommandRow entry={entry} />;
    case "tools":
      // Two or more calls in a row fold into one line (decision 0101); a lone call keeps its own row.
      return entry.tools.length > 1 ? (
        <ChatToolGroup tools={entry.tools} renderLines={renderToolLines} onOpen={onOpenFile} />
      ) : (
        <div className="flex flex-col gap-0.5">
          {entry.tools.map((tool) => (
            <ChatToolRow
              key={tool.id}
              tool={tool}
              renderLines={renderToolLines}
              onOpen={onOpenFile}
            />
          ))}
        </div>
      );
    case "plan":
      return <ChatPlanRow entry={entry} />;
    case "changes":
      return <ChatChangesRow entry={entry} onOpenFile={onOpenFile} />;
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

/**
 * A message's time and Copy (decision 0102), shown while the message is hovered or holds focus. The row keeps its
 * height when hidden, so the list does not move under the pointer.
 */
function MessageActions({
  text,
  time,
  onCopy,
  side,
}: {
  text: string;
  time: string | undefined;
  onCopy: ChatThreadProps["onCopy"];
  /** `end` under the user's bubble (time first), `start` under the agent's message (Copy first). */
  side: "start" | "end";
}) {
  if (!time && !onCopy) return null;
  const timeLabel = time && <span className="px-1.5">{time}</span>;
  return (
    <div
      data-slot="message-actions"
      className={cn(
        "flex h-6 items-center gap-0.5 text-caption text-fg-subtle opacity-0 transition-opacity group-focus-within:opacity-100 group-hover:opacity-100",
        side === "end" && "flex-row-reverse",
      )}
    >
      {onCopy && (
        <button
          type="button"
          aria-label="Copy message"
          onClick={() => onCopy(text)}
          className="flex size-6 cursor-pointer items-center justify-center rounded-row border-0 bg-transparent p-0 text-fg-subtle hover:bg-fill-hover hover:text-fg focus-visible:ring-2 focus-visible:ring-line-focus focus-visible:outline-none"
        >
          <Copy aria-hidden="true" className="size-3" strokeWidth={1.5} />
        </button>
      )}
      {timeLabel}
    </div>
  );
}

const NOTE_ROW_CLASS = "flex min-h-7 items-center gap-2 px-2 text-label text-fg-subtle";

/** ChatBlocks command row (decision 0089): the command as typed in monospace, then what it printed. */
function CommandRow({ entry }: { entry: Extract<ChatEntry, { kind: "command" }> }) {
  const Icon = entry.command.startsWith("!") ? SquareTerminal : Slash;
  return (
    <div role="note" className={NOTE_ROW_CLASS}>
      <Icon aria-hidden="true" strokeWidth={1.6} className="size-3.25 flex-none" />
      <span className="min-w-0 flex-1 break-words">
        <span className="font-mono text-fg">{entry.command}</span>
        {entry.output && ` · ${entry.output}`}
      </span>
      {entry.time && <span className="flex-none">{entry.time}</span>}
    </div>
  );
}

/** ChatBlocks notice row (decision 0089): what happened, how it ended on the icon, and when. */
function NoticeRow({ entry }: { entry: Extract<ChatEntry, { kind: "notice" }> }) {
  const Icon = { done: CircleCheck, failed: TriangleAlert, stopped: CircleStop }[entry.tone];
  const row = (
    <div role="note" className={NOTE_ROW_CLASS}>
      <Icon
        aria-hidden="true"
        strokeWidth={1.6}
        className={cn(
          "size-3.25 flex-none",
          entry.tone === "done" && statusTone("done"),
          entry.tone === "failed" && "text-danger",
        )}
      />
      {/* A stopped task or an interruption stays quiet; a finish or failure reads in fg (board ChatBlocks). */}
      <span className="min-w-0 flex-1">
        <span className={cn(entry.tone !== "stopped" && "text-fg")}>{entry.text}</span>
        {entry.detail && ` · ${entry.detail}`}
      </span>
      {entry.time && <span className="flex-none">{entry.time}</span>}
    </div>
  );
  if (!entry.preview) return row;
  // A subagent's finish holds its result, so its group can point down to it (board ChatBlocks `background`).
  return (
    <section
      id={chatNoticeAnchor(entry.id)}
      aria-label={entry.text}
      className="flex flex-col gap-0.5"
    >
      {row}
      <p className="m-0 mr-2 ml-7.25 line-clamp-2 text-label text-fg-muted">{entry.preview}</p>
    </section>
  );
}

/** "Worked for 4m 12s" (decision 0102): a finished turn's steps, folded above its answer, opening in place. */
function WorkFold({
  entry,
  ...renderers
}: { entry: Extract<ChatEntry, { kind: "work" }> } & EntryRenderers) {
  const [expanded, setExpanded] = useState(false);
  return (
    <div className="flex flex-col gap-2">
      <button
        type="button"
        aria-expanded={expanded}
        onClick={() => setExpanded(!expanded)}
        className="flex h-6 w-full cursor-pointer items-center gap-2.5 rounded-row border-0 bg-transparent p-0 text-label text-fg-subtle hover:text-fg-muted focus-visible:ring-2 focus-visible:ring-line-focus focus-visible:outline-none"
      >
        <span className="flex flex-none items-center gap-1">
          {entry.label}
          <ChevronRight
            aria-hidden="true"
            strokeWidth={2}
            className={cn("size-2.25", expanded && "rotate-90")}
          />
        </span>
        <span aria-hidden="true" className="h-px flex-1 bg-line-hair" />
      </button>
      {expanded && (
        <div
          role="group"
          aria-label={entry.label}
          className="flex flex-col gap-3.5 border-0 border-l border-solid border-line-hair pl-3"
        >
          {entry.entries.map((step) => (
            <ChatEntryView key={step.id} entry={step} {...renderers} />
          ))}
        </div>
      )}
    </div>
  );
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

export { ChatThread };
export type { ChatActivity, ChatEntry, ChatRequest, ChatSpan, ChatThreadProps };

import {
  mentionParts,
  sentImages,
  type ChatEntry,
  type ChatSpan,
} from "@sigo/conversations/headless";
import {
  ArrowDown,
  ChevronRight,
  CircleCheck,
  CircleStop,
  Copy,
  File,
  ImageIcon,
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

/** The live row (decisions 0117, 0119, 0120): what the agent is doing now, then elapsed time and tokens. */
interface ChatActivity {
  /** Such as `Editing request-card.tsx` (headless `chatStep`); `Thinking` when absent. */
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
  /**
   * While the agent works: the live row at the end of the stream, and the turn shows only its text; its calls so far
   * open under the row (decisions 0119, 0120).
   */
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
  /** Draws an image a message was sent with, filling its thumbnail, over an image icon that shows until it loads. */
  renderImage?: ((path: string) => React.ReactNode) | undefined;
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
  renderImage,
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
  // Messages the agent handed back when Stop came before its answer: they are in the composer again (decision 0119 §8).
  const [handedBack, setHandedBack] = useState<ReadonlySet<string>>(new Set());
  const shown =
    handedBack.size > 0 ? entries.filter((entry) => !handedBack.has(entry.id)) : entries;
  // A sent message shows at once until the agent's transcript records it (decision 0119 §7): dimmed as queued while the
  // agent works (decision 0117), else a plain bubble.
  const [queue, setQueue] = useState<readonly Queued[]>([]);
  const waiting = (message: Queued) => usersAfter(shown, message.after) < message.place;
  const pending = queue.filter(waiting);
  const queued = pending.map((message): ChatEntry => ({
    kind: "user",
    id: `sent-${message.id}`,
    text: message.text,
    ...(message.queued && { queued: true }),
  }));
  // The first message of a new conversation opens the stream itself, before the transcript exists (decision 0119 §7).
  const listed = status === "open" || (status === "notStarted" && pending.length > 0);
  // Until the agent reports work on a message it was just sent, the working line says only that it works.
  const working =
    activity ??
    (pending.some((message) => !message.queued) && !request ? { detail: "" } : undefined);
  // The running turn's plan leaves the stream for the board above the composer (decision 0117).
  const last = shown.at(-1);
  const plan = last?.kind === "plan" && last.running ? last : undefined;
  // While the agent works, its turn shows only its text: the calls wait behind the live row (decision 0120).
  const turn = shown.slice(shown.findLastIndex((entry) => entry.kind === "user") + 1);
  const calls = working ? turn.filter((entry) => CALL_KINDS.has(entry.kind)) : [];
  const stream = (plan ? shown.slice(0, -1) : shown).filter((entry) => !calls.includes(entry));
  const renderers = { renderMarkdown, renderToolLines, onOpenFile, onCopy, renderImage };
  return (
    <div
      data-slot="chat-thread"
      className={cn(
        "flex h-full min-h-0 flex-col font-sans text-fg",
        !bare && "bg-surface-card",
        className,
      )}
    >
      {listed ? (
        <ChatMessageList
          entries={[...stream, ...queued]}
          sends={sends}
          loadingOlder={loadingOlder}
          onLoadOlder={onLoadOlder}
          {...renderers}
          live={
            working && (
              <ChatWorkingLine
                step={working.step ?? "Thinking"}
                detail={working.detail}
                agents={
                  turn.filter(
                    (entry) => entry.kind === "subagent" && entry.agent.status === "running",
                  ).length
                }
              >
                {calls.length > 0 &&
                  calls.map((entry) => (
                    <ChatEntryView key={entry.id} entry={entry} {...renderers} />
                  ))}
              </ChatWorkingLine>
            )
          }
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
          {onSend && (
            <ChatComposer
              onSend={(text) => {
                setSends((count) => count + 1);
                const sent = onSend(text);
                const id = sends;
                // A command is recorded as a command row (0089), or not at all (`/clear`), never as a user message, so
                // a copy of it would wait forever and hold up the messages sent after it.
                if (!COMMAND.test(text))
                  setQueue([
                    ...pending,
                    {
                      id,
                      text,
                      after: shown.findLast((entry) => entry.kind === "user")?.id,
                      place: pending.length + 1,
                      queued: activity !== undefined,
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
              // The agent's suggestion is for its next message: gone once one is on its way or the agent works.
              suggestion={working || request ? undefined : composer?.suggestion}
              onStop={
                composer?.onStop &&
                (async () => {
                  const back = await composer.onStop?.();
                  if (back) {
                    setHandedBack((ids) => new Set(ids).add(back.id));
                    // The message handed back was the last one recorded when Stop was pressed, so its own copy here
                    // had already given way; keep only the copies that were still waiting then.
                    const waitingThen = new Set(pending.map((message) => message.id));
                    setQueue((all) => all.filter((message) => waitingThen.has(message.id)));
                  }
                  return back;
                })
              }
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
 * A message sent from the composer: it is in the transcript once `place` user messages follow `after`, the last
 * user message when it was sent (counting from there ignores earlier pages loaded above).
 */
interface Queued {
  readonly id: number;
  readonly text: string;
  readonly after: string | undefined;
  readonly place: number;
  /** Sent while the agent worked, so its input queued it (decision 0117). */
  readonly queued: boolean;
}

/** What the agent runs as a command: `!` shell input, or `/name` (a message starting with a path like `/Users/x` is not). */
const COMMAND = /^(?:!|\/[^\s/]+(?:\s|$))/;

function usersAfter(entries: readonly ChatEntry[], after: string | undefined): number {
  const from = after === undefined ? 0 : entries.findIndex((entry) => entry.id === after) + 1;
  return entries.slice(from).filter((entry) => entry.kind === "user").length;
}

/** Entries that are the agent's process rather than its text: they fold behind the live row while it works. */
const CALL_KINDS: ReadonlySet<ChatEntry["kind"]> = new Set(["tools", "subagent"]);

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
  "renderMarkdown" | "renderToolLines" | "onOpenFile" | "onCopy" | "renderImage"
>;

function ChatMessageList({
  entries,
  sends = 0,
  loadingOlder = false,
  onLoadOlder,
  live,
  ...renderers
}: {
  entries: readonly ChatEntry[];
  sends?: number;
  loadingOlder?: boolean | undefined;
  onLoadOlder?: (() => void) | undefined;
  /** The live row, the stream's last row while the agent works. */
  live?: React.ReactNode;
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
          {live}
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
  renderImage,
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
      return (
        <UserMessage
          entry={entry}
          onOpenFile={onOpenFile}
          onCopy={onCopy}
          renderImage={renderImage}
        />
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
/**
 * A message the user sent (decisions 0089, 0090): the images it was sent with above it, as thumbnails that open in the
 * file peek, and its `@` file references as chips. Sent while the agent works and not in its transcript yet, it is
 * dimmed with nothing to act on (decision 0117); the board's 55% opacity reads 3.7:1 (WCAG 1.4.3), so a fainter bubble
 * and fg-muted text dim it instead.
 */
function UserMessage({
  entry,
  onOpenFile,
  onCopy,
  renderImage,
}: { entry: Extract<ChatEntry, { kind: "user" }> } & Pick<
  EntryRenderers,
  "onOpenFile" | "onCopy" | "renderImage"
>) {
  const { images, text } = sentImages(entry.text);
  const open = entry.queued ? undefined : onOpenFile;
  const words = mentionParts(text).map((part, index) =>
    typeof part === "string" ? (
      part
    ) : (
      // oxlint-disable-next-line react/no-array-index-key -- the parts of one fixed text, so order is identity
      <FileChip key={index} path={part.mention} onOpenFile={open} />
    ),
  );
  return (
    <div className="group flex max-w-[78%] flex-col items-end gap-1 self-end">
      {images.length > 0 && (
        <div
          role="group"
          aria-label={images.length === 1 ? "1 image" : `${images.length} images`}
          className="mb-0.5 flex flex-wrap justify-end gap-1.5"
        >
          {images.map((path) => (
            <ImageThumbnail key={path} path={path} onOpenFile={open} renderImage={renderImage} />
          ))}
        </div>
      )}
      {entry.queued ? (
        <div className="rounded-bubble bg-fill-faint px-3.5 py-2 text-fg-muted">
          <span className="block text-caption">Queued</span>
          {words}
        </div>
      ) : (
        <>
          {text && <div className="rounded-bubble bg-fill-regular px-3.5 py-2">{words}</div>}
          <MessageActions text={entry.text} time={entry.time} onCopy={onCopy} side="end" />
        </>
      )}
    </div>
  );
}

/** The last part of a path, which a chip or thumbnail is named by. */
function baseName(path: string): string {
  return (
    path
      .replace(/[\\/]+$/u, "")
      .split(/[\\/]/u)
      .at(-1) || path
  );
}

/** An `@` file reference in a sent message (decision 0089): its name, the whole path on hover; opens in the file peek. */
function FileChip({
  path,
  onOpenFile,
}: {
  path: string;
  onOpenFile: ((open: ChatToolOpen) => void) | undefined;
}) {
  const look =
    "inline-flex h-5 items-center gap-1 rounded-inner bg-fill-strong px-1.5 align-top font-mono text-label text-fg";
  const content = (
    <>
      <File aria-hidden="true" className="size-3 flex-none text-fg-subtle" />
      {baseName(path)}
    </>
  );
  return onOpenFile ? (
    <button
      type="button"
      title={path}
      onClick={() => onOpenFile({ file: path })}
      className={cn(
        look,
        "cursor-pointer border-0 hover:bg-fill-strong/80 focus-visible:ring-2 focus-visible:ring-line-focus focus-visible:outline-none",
      )}
    >
      {content}
    </button>
  ) : (
    <span title={path} className={look}>
      {content}
    </span>
  );
}

/** An image a message was sent with (decision 0089): a thumbnail that opens it in the file peek. */
function ImageThumbnail({
  path,
  onOpenFile,
  renderImage,
}: {
  path: string;
  onOpenFile: ((open: ChatToolOpen) => void) | undefined;
  renderImage: ((path: string) => React.ReactNode) | undefined;
}) {
  const look =
    "relative grid h-24 w-38 flex-none place-items-center overflow-hidden rounded-row bg-surface-ground p-0 ring-[0.5px] ring-line-hair";
  // The icon stays under the image, so a thumbnail still loading, gone or unreadable shows it.
  const content = (
    <>
      <ImageIcon aria-hidden="true" className="size-5 text-fg-subtle" />
      {renderImage && <span className="absolute inset-0">{renderImage(path)}</span>}
    </>
  );
  return onOpenFile ? (
    <button
      type="button"
      aria-label={`Open image ${baseName(path)}`}
      title={path}
      onClick={() => onOpenFile({ file: path })}
      className={cn(
        look,
        "cursor-zoom-in border-0 focus-visible:ring-2 focus-visible:ring-line-focus focus-visible:outline-none",
      )}
    >
      {content}
    </button>
  ) : (
    <div role="img" aria-label={`Image ${baseName(path)}`} title={path} className={look}>
      {content}
    </div>
  );
}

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

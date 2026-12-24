import {
  splitLiveRun,
  undoMessage,
  type ChatEntry,
  type ChatSpan,
} from "@sigo/conversations/headless";
import { useRef, useState } from "react";

import { ChatBackgroundStrip, useChatBackground } from "./chat-background-strip.tsx";
import { ChatComposer, type ChatComposerHandle } from "./chat-composer.tsx";
import { ChatNoticeCard } from "./chat-notice.tsx";
import { ChatTaskBoard } from "./chat-task-board.tsx";
import { ChatEntryView } from "./chat-thread-entry.tsx";
import { ChatMessageList } from "./chat-thread-list.tsx";
import {
  ChatIntro,
  ChatSkeleton,
  ChatStatusNotice,
  type ChatMenuKey,
} from "./chat-thread-status.tsx";
import type { ChatActivity, ChatRequest, ChatThreadProps } from "./chat-thread-types.ts";
import { ChatWorkingLine } from "./chat-working-line.tsx";
import { cn } from "./lib/utils.ts";
import { writingEvents } from "./lib/writing.ts";
import { AnimatePresence, m, presence } from "./motion/index.ts";
import { RequestCard } from "./request-card.tsx";

/**
 * Desktop chat view (ChatThread design board, decisions 0028-0033): messages stick to the bottom, tool calls collapse to one line,
 * and a Request card is pinned above the composer while the terminal waits for your reply. Presentational only: does not read conversation logs or write to the terminal directly; everything goes through callbacks.
 */
function ChatThread({
  entries,
  status = "open",
  agent,
  where,
  statusDetail,
  onRetry,
  request,
  activity,
  tasksFolded,
  onTasksFolded,
  onSend,
  notice,
  onDismissNotice,
  view = "normal",
  onView,
  renderMarkdown,
  renderToolLines,
  onOpenFile,
  onCopy,
  renderImage,
  composer,
  loadingOlder,
  onLoadOlder,
  onKey,
  onAnswer,
  onTerminal,
  bare = false,
  className,
}: ChatThreadProps) {
  // Counts the user's own sends: each one brings the list back to the latest (decision 0091 only bars moving on its own).
  const [sends, setSends] = useState(0);
  const composerRef = useRef<ChatComposerHandle>(null);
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
  const turn = shown.slice(shown.findLastIndex((entry) => entry.kind === "user") + 1);
  // While the agent works, the run in progress waits behind the live row, which opens to it one call a row; earlier
  // runs stay in place (decision 0150).
  const settled = plan ? shown.slice(0, -1) : shown;
  const { stream, run } = working ? splitLiveRun(settled) : { stream: settled, run: [] };
  // oxlint-disable-next-line oxc/no-map-spread -- the entries are props, so the live row draws unfolded copies
  const calls = run.map((entry) => (entry.kind === "tools" ? { ...entry, fold: false } : entry));
  // Sends what the composer or the changes card's Undo hands over (decision 0119 §7).
  const send =
    onSend &&
    ((text: string) => {
      setSends((count) => count + 1);
      const sent = onSend(text);
      const id = sends;
      // A command is recorded as a command row (0089), or not at all (`/clear`), never as a user message, so a copy of
      // it would wait forever and hold up the messages sent after it.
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
    });
  const renderers = {
    renderMarkdown,
    renderToolLines,
    onOpenFile,
    onCopy,
    renderImage,
    onUndo: send && ((files: Parameters<typeof undoMessage>[0]) => void send(undoMessage(files))),
  };
  // Background work lasts across turns, so the strip reads the whole conversation (decision 0136).
  const background = useChatBackground(shown);
  return (
    <div
      data-slot="chat-thread"
      {...writingEvents}
      // Ctrl+O switches Normal and Detailed while Chat has focus, as in the Claude app (decision 0150).
      onKeyDown={(event) => {
        if (!onView || !event.ctrlKey || event.metaKey || event.altKey || event.key !== "o") return;
        event.preventDefault();
        onView(view === "detailed" ? "normal" : "detailed");
      }}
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
                {calls.map((entry) => (
                  <ChatEntryView key={entry.id} entry={entry} {...renderers} />
                ))}
              </ChatWorkingLine>
            )
          }
        />
      ) : status === "loading" ? (
        <ChatSkeleton />
      ) : status === "notStarted" ? (
        <ChatIntro
          agent={agent}
          agentName={composer?.agentName}
          where={where}
          // A pill for each menu the composer opens; a read-only thread has none.
          menus={MENU_KEYS.filter(
            (key) => onSend && (key === "/" ? composer?.listCommands : composer?.searchFiles),
          )}
          onMenu={(key) => composerRef.current?.openMenu(key)}
        />
      ) : (
        <ChatStatusNotice
          status={status}
          detail={statusDetail}
          onRetry={onRetry}
          onTerminal={onTerminal}
        />
      )}
      {/* A request does not always take the focus, so it is announced (decision 0186). */}
      <span aria-live="polite" className="sr-only">
        {request && !request.settled ? `Waiting for reply: ${request.question}` : ""}
      </span>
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
            {background.items.length > 0 && status === "open" && (
              <m.div key="background" {...presence.rise}>
                <ChatBackgroundStrip items={background.items} onDismiss={background.dismiss} />
              </m.div>
            )}
          </AnimatePresence>
          {notice && onDismissNotice && (
            <ChatNoticeCard notice={notice} onTerminal={onTerminal} onDismiss={onDismissNotice} />
          )}
          {send && (
            <ChatComposer
              ref={composerRef}
              onSend={send}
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
                    onAnswer={onAnswer}
                    onTerminal={onTerminal}
                  />
                )
              }
              refused={
                request && !request.settled
                  ? request.options || request.questions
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

const MENU_KEYS: readonly ChatMenuKey[] = ["/", "@"];

/** What the agent runs as a command: `!` shell input, or `/name` (a message starting with a path like `/Users/x` is not). */
const COMMAND = /^(?:!|\/[^\s/]+(?:\s|$))/;

function usersAfter(entries: readonly ChatEntry[], after: string | undefined): number {
  const from = after === undefined ? 0 : entries.findIndex((entry) => entry.id === after) + 1;
  return entries.slice(from).filter((entry) => entry.kind === "user").length;
}

export { ChatThread };
export type { ChatActivity, ChatEntry, ChatRequest, ChatSpan, ChatThreadProps };

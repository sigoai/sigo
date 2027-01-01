import type { BotConversationStore } from "@sigo/bots/client";
import {
  aroundAnswer,
  botReplyText,
  isStoppedReply,
  isToldByMessage,
  withdrawnCard,
  lastPictureMessage,
  messageDelivery,
  messageKey,
  messagesWithoutRoom,
  summaryFailedLine,
  toldActivity,
  waitingMessageId,
  withOutgoing,
  withTimed,
  type ActiveBotTurn,
  type BotConversationItem,
  type BotDecisionCardView,
  type BotTurnWait,
  type UnansweredCard,
} from "@sigo/bots/contract";
import {
  messageAct,
  useLiveReplyKept,
  type OutgoingConversation,
  type WaitingMessagesView,
  useTurnProgress,
} from "@sigo/bots/headless";
import { Fragment, type ReactNode, type RefObject } from "react";

import { BotReplyNote, Button, MessageActions, toast } from "../../ui/index.ts";
import { copyText } from "../../ui/lib/clipboard.ts";
import { RoutineReportRow, type RoutineReports } from "../routines/routine-reports.tsx";
import { ActivitySummaryRow, BotLiveActivity } from "./bot-activity-row.tsx";
import { BotAskCard } from "./bot-ask-card.tsx";
import { BotLiveReply } from "./bot-live-reply.tsx";
import { BotMemoryLines, type TimelineMemory } from "./bot-memory-lines.tsx";
import type { AttachmentReach } from "./bot-message-attachments.tsx";
import { BotReplyBody } from "./bot-reply-body.tsx";
import { BotTimeline, type BotTimelineHandle } from "./bot-timeline.tsx";
import { BotTurnWaits } from "./bot-turn-waits.tsx";
import { BotUserMessage } from "./bot-user-message.tsx";
import { MessageSight } from "./message-sight.tsx";
import { TaskResultMessage } from "./task-result-message.tsx";

/** The older messages could not be summed up. */
export interface FailedSummary {
  readonly trying: boolean;
  /** Undefined while its computer is away. */
  readonly onTryAgain: (() => void) | undefined;
}

interface BotChatTimelineProps {
  /** The result that a link led to. */
  readonly linked?: string | undefined;
  readonly timelineRef: RefObject<BotTimelineHandle | null>;
  readonly items: readonly BotConversationItem[];
  /** What this device wrote and the computer has not confirmed. */
  readonly outgoing: OutgoingConversation;
  /** Changing and canceling what the computer does not have. */
  readonly waiting: Pick<WaitingMessagesView, "find" | "isCanceled" | "shows" | "act">;
  /** Asks the model once more about a message that got no answer. */
  readonly onRetryCard: (card: UnansweredCard) => void;
  readonly routines?: RoutineReports;
  /** The Local Tasks and their results, below what was said. */
  readonly taskCards: ReactNode;
  readonly activeTurn: ActiveBotTurn | null;
  /** What the turn of the newest message waits for, while the shared slots of the Bot are taken. */
  readonly waits?: BotTurnWait | undefined;
  readonly failedSummary?: FailedSummary | undefined;
  readonly conversation: BotConversationStore;
  readonly bot: { readonly id: string; readonly name: string };
  readonly cardsById: ReadonlyMap<string, BotDecisionCardView>;
  readonly memory: TimelineMemory;
  readonly environmentId: string;
  readonly reach: AttachmentReach;
  readonly hasEarlierMessages: boolean;
  readonly loadingEarlier: boolean;
  readonly onLoadEarlier: () => Promise<void>;
  /** Opens the page of a Task. */
  readonly onOpenTask: (taskId: string) => void;
  readonly onOpenOutside: (id: string) => void;
  readonly onChangeModel: () => void;
}

/** A settled card has nothing left to answer. */
const NO_ANSWER = () => undefined;

const itemBefore = (items: readonly BotConversationItem[], { seq }: BotConversationItem) =>
  items.findLast((item) => item.seq < seq);
const itemAfter = (items: readonly BotConversationItem[], { seq }: BotConversationItem) =>
  items.find((item) => item.seq > seq);

/** What was said and decided, what the Bot gave out, and the reply that is being written. */
export function BotChatTimeline({
  timelineRef,
  linked,
  items,
  outgoing,
  waiting,
  onRetryCard,
  taskCards,
  routines,
  activeTurn,
  waits,
  failedSummary,
  conversation,
  bot,
  cardsById,
  memory,
  environmentId,
  reach,
  hasEarlierMessages,
  loadingEarlier,
  onLoadEarlier,
  onOpenOutside,
  onOpenTask,
  onChangeModel,
}: BotChatTimelineProps) {
  const waitsUnder = waitingMessageId(items, activeTurn, waits);
  const noRoom = messagesWithoutRoom(items, cardsById.values()).length > 0;
  const withPicture = lastPictureMessage(items);
  const replyIsKept = useLiveReplyKept(conversation, activeTurn?.turnId);
  const said = withTimed(
    items,
    (routines?.conversations ?? []).flatMap((selection) =>
      selection.hit.state.kind === "reported"
        ? [
            {
              kind: "report" as const,
              selection,
              createdAt: selection.hit.createdAt,
            },
          ]
        : [],
    ),
  );
  const act = messageAct({ outgoing, waiting: waiting.act, onRetryCard, onChangeModel });
  const progress = useTurnProgress(conversation, activeTurn?.turnId);
  const { above, below } = aroundAnswer(withOutgoing(said, outgoing.messages), progress);
  const row = (item: (typeof above)[number]) => {
    if (item.kind === "outgoing")
      return (
        <BotUserMessage
          key={item.id}
          item={item.message}
          delivery={outgoing.deliveryOf(item.message)}
          shows={waiting.shows(item.id)}
          onAction={(action) => act.outgoing(item.message, action)}
          botId={bot.id}
          botName={bot.name}
          reach={reach}
        />
      );
    if (item.kind === "report")
      return (
        routines && (
          <RoutineReportRow
            key={item.selection.hit.id}
            selection={item.selection}
            reports={routines}
          />
        )
      );
    if (item.kind === "system_notice") {
      if (item.code === "stopped") {
        if (isStoppedReply(itemBefore(items, item), item)) return null;
        return (
          <BotReplyNote key={item.id} slot="bot-turn-stopped">
            {item.text}
          </BotReplyNote>
        );
      }
      return (
        <div
          key={item.id}
          role="separator"
          aria-label={item.code === "created" ? "New" : "Notice"}
          className="flex items-center gap-2.5 text-label text-fg-subtle"
        >
          <span className="h-px flex-1 bg-line-hair" />
          <span>{item.text}</span>
          <span className="h-px flex-1 bg-line-hair" />
        </div>
      );
    }
    if (item.kind === "decision_card") {
      const card = cardsById.get(item.cardId);
      // What waits stands in the card at the bottom; in the text it only leaves its line.
      if (!card || (card.status === "pending" && card.kind !== "delivery")) return null;
      if (isToldByMessage(card)) return null;
      return (
        <BotAskCard
          key={item.id}
          environmentId={environmentId}
          bot={bot}
          card={card}
          onAnswer={NO_ANSWER}
          onOpenOutside={onOpenOutside}
        />
      );
    }
    if (item.kind === "canceled_message" && !waiting.isCanceled(messageKey(item))) return null;
    if (item.kind === "user_message" || item.kind === "canceled_message") {
      const key = messageKey(item);
      const entry = waiting.find(key);
      const delivery = messageDelivery(item, items, cardsById.values(), entry, progress);
      const message = (
        <BotUserMessage
          key={key}
          item={item}
          delivery={delivery}
          onAction={(action) => act.delivered(item, delivery, action)}
          shows={entry && waiting.shows(key)}
          answering={activeTurn !== null}
          botId={bot.id}
          botName={bot.name}
          reach={reach}
          sight={
            item.id === withPicture && (
              <MessageSight reach={reach} bot={bot} onChangeModel={onChangeModel} />
            )
          }
        />
      );
      if (!waits || item.id !== waitsUnder) return message;
      return [message, <BotTurnWaits key="waits" botName={bot.name} wait={waits} />];
    }
    if (item.kind === "activity_summary") {
      const { steps, remembered } = toldActivity(item.entries);
      return (
        <Fragment key={item.id}>
          {steps.length > 0 && <ActivitySummaryRow label={item.label} entries={steps} />}
          <BotMemoryLines receipts={remembered} memory={memory} />
        </Fragment>
      );
    }
    if (item.kind === "task_result")
      return <TaskResultMessage key={item.id} item={item} onOpenTask={onOpenTask} />;
    const words = botReplyText(item.parts);
    const again = reach.online ? withdrawnCard(item, cardsById.values()) : undefined;
    return (
      <div key={item.id} data-slot="bot-assistant-message" className="group min-w-0">
        <BotReplyBody
          item={item}
          botName={bot.name}
          reach={reach}
          stopped={isStoppedReply(item, itemAfter(items, item))}
          onTryAgain={again && (() => onRetryCard(again))}
        />
        {/* The session Chat's hover Copy, a check once copied (decision 0148). */}
        {words && <MessageActions onCopy={() => copyText(words, "Could not copy the message.")} />}
      </div>
    );
  };
  return (
    <BotTimeline ref={timelineRef} linked={linked}>
      {hasEarlierMessages && (
        <div className="flex justify-center">
          <Button
            type="button"
            size="small"
            variant="secondary"
            disabled={loadingEarlier}
            data-slot="bot-load-earlier-button"
            onClick={() => {
              timelineRef.current?.pauseFollowing();
              void onLoadEarlier().catch(() => {
                toast.error(
                  "Could not read earlier messages. Try again when the Computer is online.",
                );
              });
            }}
          >
            {loadingEarlier ? "Loading earlier messages…" : "Load earlier messages"}
          </Button>
        </div>
      )}
      {above.map(row)}

      {taskCards}

      {/* A turn that runs has tried it again, and the card of a full conversation says it itself. */}
      {failedSummary && !activeTurn && !noRoom && (
        <BotReplyNote
          slot="bot-summary-failed"
          action={
            failedSummary.onTryAgain && {
              label: "Try again",
              pending: failedSummary.trying,
              run: failedSummary.onTryAgain,
            }
          }
        >
          {summaryFailedLine(bot.name)}
        </BotReplyNote>
      )}

      {activeTurn && !replyIsKept && (
        <div key={activeTurn.turnId} className="flex min-w-0 flex-col gap-2.5">
          <BotLiveActivity conversation={conversation} turnId={activeTurn.turnId} />
          <BotLiveReply conversation={conversation} turnId={activeTurn.turnId} />
        </div>
      )}
      {below.map(row)}
    </BotTimeline>
  );
}

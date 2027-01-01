import type { BotConversationStore } from "@sigo/bots/client";
import {
  botReplyText,
  isToldByMessage,
  lastPictureMessage,
  memoryWithout,
  messageDelivery,
  messageKey,
  outgoingDelivery,
  rememberedWords,
  toldActivity,
  waitingMessageId,
  withOutgoing,
  type ActiveBotTurn,
  type BotConversationItem,
  type BotDecisionCardView,
  type BotDocument,
  type BotTurnWait,
  type MemoryReceipt,
  type UnansweredCard,
} from "@sigo/bots/contract";
import { messageAct, type OutgoingConversation } from "@sigo/bots/headless";
import { Fragment, type ReactNode, type RefObject } from "react";

import { Button, MessageActions, toast } from "../../ui/index.ts";
import { copyText } from "../../ui/lib/clipboard.ts";
import { RoutineReportRow, type RoutineReports } from "../routines/routine-reports.tsx";
import { ActivitySummaryRow, BotLiveActivity } from "./bot-activity-row.tsx";
import { BotAskCard } from "./bot-ask-card.tsx";
import { BotLiveReply } from "./bot-live-reply.tsx";
import type { AttachmentReach } from "./bot-message-attachments.tsx";
import { BotReplyBody } from "./bot-reply-body.tsx";
import { BotTimeline, type BotTimelineHandle } from "./bot-timeline.tsx";
import { BotTurnWaits } from "./bot-turn-waits.tsx";
import { BotUserMessage } from "./bot-user-message.tsx";
import { MessageSight } from "./message-sight.tsx";
import { TaskResultMessage } from "./task-result-message.tsx";

/** What the Bot remembers, for the lines that say what it wrote there. */
export interface TimelineMemory {
  readonly documents: readonly BotDocument[];
  readonly onOpen: () => void;
  /** Undefined while its computer is away. */
  readonly onForget: ((receipt: MemoryReceipt) => void) | undefined;
}

interface BotChatTimelineProps {
  /** The result that a link led to. */
  readonly linked?: string | undefined;
  readonly timelineRef: RefObject<BotTimelineHandle | null>;
  readonly items: readonly BotConversationItem[];
  /** What this device wrote and the computer has not confirmed. */
  readonly outgoing: OutgoingConversation;
  /** Puts the words of a message that did not go in the message field. */
  readonly onEditMessage: (text: string) => void;
  /** Asks the model once more about a message that got no answer. */
  readonly onRetryCard: (card: UnansweredCard) => void;
  readonly routines?: RoutineReports;
  /** The Local Tasks and their results, below what was said. */
  readonly taskCards: ReactNode;
  readonly activeTurn: ActiveBotTurn | null;
  /** What the turn of the newest message waits for, while the shared slots of the Bot are taken. */
  readonly waits?: BotTurnWait | undefined;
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

/** What was said and decided, what the Bot gave out, and the reply that is being written. */
export function BotChatTimeline({
  timelineRef,
  linked,
  items,
  outgoing,
  onEditMessage,
  onRetryCard,
  taskCards,
  routines,
  activeTurn,
  waits,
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
  const withPicture = lastPictureMessage(items);
  const said = [
    ...items,
    ...(routines?.conversations ?? []).flatMap((selection) =>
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
  ].sort((a, b) => a.createdAt - b.createdAt);
  const act = messageAct({ outgoing, onEdit: onEditMessage, onRetryCard, onChangeModel });
  const timeline = withOutgoing(said, outgoing.messages);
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
      {timeline.map((item) => {
        if (item.kind === "outgoing")
          return (
            <BotUserMessage
              key={item.id}
              item={item.message}
              delivery={outgoingDelivery(item.message)}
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
            return (
              <p
                key={item.id}
                data-slot="bot-turn-stopped"
                className="m-0 text-label text-fg-subtle"
              >
                {item.text}
              </p>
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
        if (item.kind === "user_message") {
          const delivery = messageDelivery(item, items, cardsById.values());
          const message = (
            <BotUserMessage
              key={messageKey(item)}
              item={item}
              delivery={delivery}
              onAction={(action) => act.delivered(delivery, action)}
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
              {remembered.map((receipt) => (
                <RememberedLine key={receipt.id} receipt={receipt} memory={memory} />
              ))}
            </Fragment>
          );
        }
        if (item.kind === "task_result")
          return <TaskResultMessage key={item.id} item={item} onOpenTask={onOpenTask} />;
        return (
          <div key={item.id} data-slot="bot-assistant-message" className="group min-w-0">
            <BotReplyBody item={item} botName={bot.name} reach={reach} />
            {/* The session Chat's hover Copy, a check once copied (decision 0148). */}
            <MessageActions
              onCopy={() => copyText(botReplyText(item.parts), "Could not copy the message.")}
            />
          </div>
        );
      })}

      {taskCards}

      {activeTurn &&
        !items.some(
          (item) => item.kind === "assistant_message" && item.turnId === activeTurn.turnId,
        ) && (
          <div key={activeTurn.turnId} className="flex min-w-0 flex-col gap-2.5">
            <BotLiveActivity conversation={conversation} turnId={activeTurn.turnId} />
            <BotLiveReply conversation={conversation} turnId={activeTurn.turnId} />
          </div>
        )}
    </BotTimeline>
  );
}

const QUIET =
  "cursor-pointer rounded-inner border-0 bg-transparent px-1 py-0.5 text-body transition-colors outline-none hover:bg-fill-hover focus-visible:ring-2 focus-visible:ring-line-focus";

/**
 * What the Bot wrote into Memory, where it happened (DeskBotChat `state=remembered`, decision 0255). The words open
 * Memory, and Undo is there as long as the line is there unchanged.
 */
function RememberedLine({
  receipt,
  memory: { documents, onOpen, onForget },
}: {
  readonly receipt: MemoryReceipt;
  readonly memory: TimelineMemory;
}) {
  const words = rememberedWords(receipt);
  return (
    <div
      data-slot="bot-remembered"
      className="flex min-w-0 items-center gap-0.5 text-body text-fg-subtle"
    >
      <span className="flex-none">Remembered:</span>
      <button
        type="button"
        title={words}
        onClick={onOpen}
        className={`${QUIET} min-w-0 truncate text-fg-muted`}
      >
        {words}
      </button>
      {onForget && memoryWithout(documents, receipt) !== undefined && (
        <button
          type="button"
          aria-label={`Undo: forget ${words}`}
          onClick={() => onForget(receipt)}
          className={`${QUIET} flex-none font-medium text-fg`}
        >
          Undo
        </button>
      )}
    </div>
  );
}

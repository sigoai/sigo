import type { BotConversationStore } from "@sigo/bots/client";
import {
  formatBotRelativeTime,
  botReplyText,
  type ActiveBotTurn,
  type BotConversationItem,
  type BotDecisionAnswer,
  type BotDecisionCardView,
} from "@sigo/bots/contract";
import { Reply } from "lucide-react";
import type { ReactNode, RefObject } from "react";

import { ReplyMarkdown } from "../../ui/code/reply-markdown.tsx";
import { BotDecisionCard, Button, MessageActions, toast } from "../../ui/index.ts";
import { copyText } from "../../ui/lib/clipboard.ts";
import { ConnectServicesCardBody } from "../connectors/connect-services-card-body.tsx";
import { ConnectorCardInChat } from "../connectors/connector-card-in-chat.tsx";
import { AutomationCardBody } from "../routines/automation-card-body.tsx";
import { ActivitySummaryRow, BotLiveActivity } from "./bot-activity-row.tsx";
import { BotFirstMessagePrompts } from "./bot-first-message.tsx";
import { BotLiveReply } from "./bot-live-reply.tsx";
import { BotTimeline, type BotTimelineHandle } from "./bot-timeline.tsx";

interface BotChatTimelineProps {
  readonly linkedTask?: string | undefined;
  readonly linkedItem?: string | undefined;
  readonly timelineRef: RefObject<BotTimelineHandle | null>;
  readonly items: readonly BotConversationItem[];
  /** What waits for the owner on the Local Tasks. */
  readonly taskCards: ReactNode;
  readonly activeTurn: ActiveBotTurn | null;
  readonly conversation: BotConversationStore;
  readonly bot: { readonly id: string; readonly name: string };
  readonly cardsById: ReadonlyMap<string, BotDecisionCardView>;
  readonly environmentId: string;
  readonly now: number;
  readonly hasEarlierMessages: boolean;
  readonly loadingEarlier: boolean;
  readonly isFirstMessage: boolean;
  readonly firstMessageDisabled: boolean;
  readonly answerPending: boolean;
  readonly onLoadEarlier: () => Promise<void>;
  readonly onSendStarter: (text: string) => void;
  readonly onViewGuardrails: () => void;
  readonly onAnswer: (card: BotDecisionCardView, answer: BotDecisionAnswer) => void;
  readonly onOpenBotSettings: () => void;
  readonly onOpenOutside?: ((id: string) => void) | undefined;
  readonly onStartReply: (card: BotDecisionCardView) => void;
  readonly onReply: (cardId: string, text: string) => void;
}

/**
 * Conversation timeline body: notices, decision cards, user and assistant messages, live activity,
 * first-message starters, and the streaming reply.
 */
export function BotChatTimeline({
  timelineRef,
  linkedItem,
  linkedTask,
  items,
  taskCards,
  activeTurn,
  conversation,
  bot,
  cardsById,
  environmentId,
  now,
  hasEarlierMessages,
  loadingEarlier,
  isFirstMessage,
  firstMessageDisabled,
  answerPending,
  onLoadEarlier,
  onSendStarter,
  onViewGuardrails,
  onAnswer,
  onOpenBotSettings,
  onOpenOutside,
  onStartReply,
  onReply,
}: BotChatTimelineProps) {
  return (
    <BotTimeline ref={timelineRef} linked={linkedItem ?? linkedTask}>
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
      {items.map((item) => {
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
          if (!card) return null;
          const relTime = formatBotRelativeTime(card.settledAt ?? card.createdAt, now);
          if (card.kind === "connector")
            return (
              <ConnectorCardInChat
                key={item.id}
                environmentId={environmentId}
                bot={bot}
                card={card}
                when={relTime}
                currentDeviceLabel="This computer"
                pending={answerPending}
                onNotNow={() => onAnswer(card, { decision: "not_now" })}
              />
            );
          const settingContent =
            card.kind === "setting" && card.payload.settingKind === "connect" ? (
              <ConnectServicesCardBody
                environmentId={environmentId}
                botId={bot.id}
                details={card.payload.details}
                disabled={card.status !== "pending"}
              />
            ) : card.kind === "setting" && card.payload.settingKind === "automation" ? (
              <AutomationCardBody details={card.payload.details} />
            ) : undefined;
          return (
            <div
              key={item.id}
              data-linked-decision={linkedItem === item.id ? "" : undefined}
              className={linkedItem === item.id ? "rounded-panel ring-2 ring-accent" : undefined}
            >
              <BotDecisionCard
                card={card}
                currentDeviceLabel="This computer"
                timeLabel={card.status === "pending" ? `waiting ${relTime}` : relTime}
                pending={answerPending}
                onAnswer={(answer) => onAnswer(card, answer)}
                botName={bot.name}
                onOpenModelSettings={onOpenBotSettings}
                onOpenBotSettings={onOpenBotSettings}
                onOpenOutside={onOpenOutside}
                onStartReply={() => onStartReply(card)}
                onReply={(text) => onReply(card.id, text)}
                {...(settingContent !== undefined && { settingContent })}
              />
            </div>
          );
        }
        if (item.kind === "user_message") {
          return (
            <div key={item.id} className="flex max-w-[78%] flex-col gap-1 self-end">
              <div
                data-slot="bot-user-message"
                data-steered={item.steered ? "true" : undefined}
                data-reply-card={item.replyToCardId}
                className="flex flex-col gap-1 rounded-bubble bg-fill-regular px-4 py-2.5 text-body-xl whitespace-pre-wrap text-fg"
              >
                {item.replyToCardId && (
                  <span className="inline-flex items-center gap-1 text-label text-fg-subtle">
                    <Reply aria-hidden="true" className="size-3 flex-none" />
                    <span>{item.replyToTitle ?? "Quoted decision"}</span>
                  </span>
                )}
                <span>{item.text}</span>
              </div>
              {item.source.kind === "chat_account" && (
                <span className="self-end pr-4 text-label text-fg-subtle">
                  via <bdi>{item.source.label}</bdi>
                </span>
              )}
            </div>
          );
        }
        if (item.kind === "activity_summary") {
          return <ActivitySummaryRow key={item.id} label={item.label} entries={item.entries} />;
        }
        return (
          <div key={item.id} data-slot="bot-assistant-message" className="group min-w-0">
            <ReplyMarkdown text={botReplyText(item.parts)} />
            {/* The session Chat's hover Copy, a check once copied (decision 0148). */}
            <MessageActions
              onCopy={() => copyText(botReplyText(item.parts), "Could not copy the message.")}
            />
          </div>
        );
      })}

      {taskCards}

      {isFirstMessage && (
        <BotFirstMessagePrompts
          disabled={firstMessageDisabled}
          onSelectStarter={onSendStarter}
          onViewGuardrails={onViewGuardrails}
        />
      )}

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

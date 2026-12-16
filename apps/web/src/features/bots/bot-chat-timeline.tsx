import type { BotConversationStore } from "@sigo/bots/client";
import {
  formatBotRelativeTime,
  botReplyText,
  type ActiveBotTurn,
  type BotConversationItem,
  type BotDecisionAnswer,
  type BotDecisionCardView,
  type BotDeliveryProof,
  type BotProofMedia,
  type BotTask,
  type BotTerminalRef,
} from "@sigo/bots/contract";
import { Reply } from "lucide-react";
import type { RefObject } from "react";

import { BotDecisionCard, Button, MessageActions, toast } from "../../ui/index.ts";
import { ConnectServicesCardBody } from "../connectors/connect-services-card-body.tsx";
import { useDesktopBridge } from "../desktop/use-desktop-bridge.ts";
import { copyText } from "../files/file-view-shared.tsx";
import { AutomationCardBody } from "../routines/automation-card-body.tsx";
import { ActivitySummaryRow, BotLiveActivity } from "./bot-activity-row.tsx";
import { BotFirstMessagePrompts } from "./bot-first-message.tsx";
import { BotLiveReply } from "./bot-live-reply.tsx";
import { BotReplyMarkdown } from "./bot-reply-markdown.tsx";
import { BotTimeline, type BotTimelineHandle } from "./bot-timeline.tsx";

interface BotChatTimelineProps {
  readonly timelineRef: RefObject<BotTimelineHandle | null>;
  readonly items: readonly BotConversationItem[];
  readonly tasks: readonly BotTask[];
  readonly activeTurn: ActiveBotTurn | null;
  readonly conversation: BotConversationStore;
  readonly bot: { readonly id: string; readonly name: string };
  readonly cardsById: ReadonlyMap<string, BotDecisionCardView>;
  readonly proofsById: ReadonlyMap<string, BotDeliveryProof>;
  readonly environmentId: string;
  readonly now: number;
  readonly hasEarlierMessages: boolean;
  readonly loadingEarlier: boolean;
  readonly isFirstMessage: boolean;
  readonly firstMessageDisabled: boolean;
  readonly answerPending: boolean;
  readonly correctPending: boolean;
  readonly previewBusyProofId: string | null;
  readonly onLoadEarlier: () => Promise<void>;
  readonly onSendStarter: (text: string) => void;
  readonly onViewGuardrails: () => void;
  readonly onAnswer: (card: BotDecisionCardView, answer: BotDecisionAnswer) => void;
  readonly onOpenModelSettings: () => void;
  readonly onStartReply: (card: BotDecisionCardView) => void;
  readonly onReply: (cardId: string, text: string) => void;
  readonly onOpenTerminal: (terminal: BotTerminalRef) => void;
  readonly onOpenDiff: (proofId: string, filePath?: string) => void;
  readonly onOpenPreview: (proofId: string, wake: boolean) => void;
  readonly onOpenMedia: (
    card: BotDecisionCardView,
    media: readonly BotProofMedia[],
    mediaId: string,
  ) => void;
  readonly onCorrectDelegated: (delegatedAnswerId: string, correction: string) => void;
}

function terminalRefForCard(
  card: BotDecisionCardView,
  tasks: readonly BotTask[],
): BotTerminalRef | undefined {
  if (
    card.kind === "question" ||
    card.kind === "guardrail" ||
    card.kind === "error" ||
    card.kind === "delivery"
  ) {
    if (card.payload.terminalRef) return card.payload.terminalRef;
  }
  if (card.taskId) {
    return tasks.find((t) => t.id === card.taskId)?.activeTerminal;
  }
  return undefined;
}

/**
 * Conversation timeline body: notices, decision cards, user and assistant messages, live activity,
 * first-message starters, and the streaming reply.
 */
export function BotChatTimeline({
  timelineRef,
  items,
  tasks,
  activeTurn,
  conversation,
  bot,
  cardsById,
  proofsById,
  environmentId,
  now,
  hasEarlierMessages,
  loadingEarlier,
  isFirstMessage,
  firstMessageDisabled,
  answerPending,
  correctPending,
  previewBusyProofId,
  onLoadEarlier,
  onSendStarter,
  onViewGuardrails,
  onAnswer,
  onOpenModelSettings,
  onStartReply,
  onReply,
  onOpenTerminal,
  onOpenDiff,
  onOpenPreview,
  onOpenMedia,
  onCorrectDelegated,
}: BotChatTimelineProps) {
  const desktopBridge = useDesktopBridge();
  return (
    <BotTimeline ref={timelineRef}>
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
                className="m-0 text-caption text-fg-subtle"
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
              className="flex items-center gap-2.5 text-caption text-fg-subtle"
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
          const terminal = terminalRefForCard(card, tasks);
          const relTime = formatBotRelativeTime(card.settledAt ?? card.createdAt, now);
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
          const proofId = card.kind === "delivery" ? card.payload.proofId : undefined;
          const deliveryMedia =
            card.kind === "delivery"
              ? (proofsById.get(proofId ?? "")?.media ?? card.payload.media)
              : undefined;
          return (
            <BotDecisionCard
              key={item.id}
              card={card}
              currentDeviceLabel="This computer"
              timeLabel={card.status === "pending" ? `waiting ${relTime}` : relTime}
              pending={answerPending}
              previewBusy={proofId !== undefined && previewBusyProofId === proofId}
              onAnswer={(answer) => onAnswer(card, answer)}
              botName={bot.name}
              onOpenModelSettings={onOpenModelSettings}
              onStartReply={() => onStartReply(card)}
              onReply={(text) => onReply(card.id, text)}
              {...(terminal && { onOpenTerminal: () => onOpenTerminal(terminal) })}
              {...(settingContent !== undefined && { settingContent })}
              {...(proofId && {
                onOpenPreview: () => onOpenPreview(proofId, false),
                onWakePreview: () => onOpenPreview(proofId, true),
                onOpenFileDiff: (filePath) => onOpenDiff(proofId, filePath),
              })}
              {...(deliveryMedia &&
                deliveryMedia.length > 0 && {
                  onOpenMedia: (mediaId) => onOpenMedia(card, deliveryMedia, mediaId),
                })}
            />
          );
        }
        if (item.kind === "user_message") {
          return (
            <div
              key={item.id}
              data-slot="bot-user-message"
              data-steered={item.steered ? "true" : undefined}
              data-reply-card={item.replyToCardId}
              className="flex max-w-[78%] flex-col gap-1 self-end rounded-bubble bg-fill-regular px-4 py-2.5 text-body-xl whitespace-pre-wrap text-fg"
            >
              {item.replyToCardId && (
                <span className="inline-flex items-center gap-1 text-caption text-fg-subtle">
                  <Reply aria-hidden="true" className="size-3 flex-none" />
                  <span>
                    {item.replyToTaskNumber ? `#${item.replyToTaskNumber} ` : ""}
                    {item.replyToTitle ?? "Quoted decision"}
                  </span>
                </span>
              )}
              <span>{item.text}</span>
            </div>
          );
        }
        if (item.kind === "activity_summary") {
          return (
            <ActivitySummaryRow
              key={item.id}
              label={item.label}
              entries={item.entries}
              correcting={correctPending}
              onCorrectDelegated={onCorrectDelegated}
              onOpenTerminal={onOpenTerminal}
            />
          );
        }
        return (
          <div key={item.id} data-slot="bot-assistant-message" className="group min-w-0">
            <BotReplyMarkdown text={botReplyText(item.parts)} />
            {/* The session Chat's hover Copy, a check once copied (decision 0148). */}
            <MessageActions
              text={botReplyText(item.parts)}
              time={undefined}
              onCopy={(text) => copyText(text, "Could not copy the message.", desktopBridge)}
              side="start"
            />
          </div>
        );
      })}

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
            <BotLiveActivity
              conversation={conversation}
              turnId={activeTurn.turnId}
              correcting={correctPending}
              onCorrectDelegated={onCorrectDelegated}
              onOpenTerminal={onOpenTerminal}
            />
            <BotLiveReply conversation={conversation} turnId={activeTurn.turnId} />
          </div>
        )}
    </BotTimeline>
  );
}

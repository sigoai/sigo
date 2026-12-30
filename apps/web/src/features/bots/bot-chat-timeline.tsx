import type { BotConversationStore } from "@sigo/bots/client";
import {
  botReplyText,
  waitingMessageId,
  type ActiveBotTurn,
  type BotActivityEntry,
  type BotConversationItem,
  type BotDecisionCardView,
  type BotTurnWait,
} from "@sigo/bots/contract";
import { Reply } from "lucide-react";
import type { ReactNode, RefObject } from "react";

import { ReplyMarkdown } from "../../ui/code/reply-markdown.tsx";
import { Button, MessageActions, toast } from "../../ui/index.ts";
import { copyText } from "../../ui/lib/clipboard.ts";
import { RoutineReportRow, type RoutineReports } from "../routines/routine-reports.tsx";
import { ActivitySummaryRow, BotLiveActivity } from "./bot-activity-row.tsx";
import { BotAskCard } from "./bot-ask-card.tsx";
import { BotLiveReply } from "./bot-live-reply.tsx";
import { BotTimeline, type BotTimelineHandle } from "./bot-timeline.tsx";
import { BotTurnWaits } from "./bot-turn-waits.tsx";

interface BotChatTimelineProps {
  /** The result that a link led to. */
  readonly linked?: string | undefined;
  readonly timelineRef: RefObject<BotTimelineHandle | null>;
  readonly items: readonly BotConversationItem[];
  readonly routines?: RoutineReports;
  /** The Local Tasks and their results, below what was said. */
  readonly taskCards: ReactNode;
  readonly activeTurn: ActiveBotTurn | null;
  /** What the turn of the newest message waits for, while the shared slots of the Bot are taken. */
  readonly waits?: BotTurnWait | undefined;
  readonly conversation: BotConversationStore;
  readonly bot: { readonly id: string; readonly name: string };
  readonly cardsById: ReadonlyMap<string, BotDecisionCardView>;
  readonly environmentId: string;
  readonly hasEarlierMessages: boolean;
  readonly loadingEarlier: boolean;
  readonly onLoadEarlier: () => Promise<void>;
  readonly onOpenOutside: (id: string) => void;
}

const TOLD: ReadonlySet<BotActivityEntry["kind"]> = new Set([
  "delegated_answer",
  "memory_receipt",
  "migration_receipt",
  "skill_receipt",
]);

/** A settled card has nothing left to answer. */
const NO_ANSWER = () => undefined;

/** What was said and decided, what the Bot gave out, and the reply that is being written. */
export function BotChatTimeline({
  timelineRef,
  linked,
  items,
  taskCards,
  routines,
  activeTurn,
  waits,
  conversation,
  bot,
  cardsById,
  environmentId,
  hasEarlierMessages,
  loadingEarlier,
  onLoadEarlier,
  onOpenOutside,
}: BotChatTimelineProps) {
  const waitsUnder = waitingMessageId(items, activeTurn, waits);
  const timeline = [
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
          const message = (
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
          if (!waits || item.id !== waitsUnder) return message;
          return [message, <BotTurnWaits key="waits" botName={bot.name} wait={waits} />];
        }
        if (item.kind === "activity_summary") {
          // What it read or ran is not told; what it changed or answered for its owner is (decision 0225).
          if (!item.entries.some(({ kind }) => TOLD.has(kind))) return null;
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

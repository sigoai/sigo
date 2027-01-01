import type { BotConversationStore } from "@sigo/bots/client";
import type {
  ActiveBotTurn,
  BotConversationItem,
  BotDecisionCardView,
  BotSummary,
  BotTurnWait,
} from "@sigo/bots/contract";
import type { ComponentProps, RefObject } from "react";

import type { RoutineReports } from "../routines/routine-reports.tsx";
import { BotChatTimeline, type FailedSummary } from "./bot-chat-timeline.tsx";
import { BotFirstPage, BotNewConversationPage } from "./bot-first-message.tsx";
import type { TimelineMemory } from "./bot-memory-lines.tsx";
import type { AttachmentReach } from "./bot-message-attachments.tsx";
import type { BotTimelineHandle } from "./bot-timeline.tsx";
import { BotWorkCards } from "./bot-work-cards.tsx";

type WorkCards = ComponentProps<typeof BotWorkCards>;

const NO_EARLIER = { has: false, loading: false, load: async () => undefined };

/**
 * What stands above the message field of a Bot's page: the Main conversation with the reports of its Routines and the
 * work of its Local Tasks, a Side conversation, or the page of a conversation that nobody wrote in yet.
 */
export function BotPageStream({
  notice,
  shows,
  timelineRef,
  linked,
  items,
  outgoing,
  onEditMessage,
  onRetryCard,
  activeTurn,
  waits,
  failedSummary,
  conversation,
  bot,
  cardsById,
  memory,
  environmentId,
  earlier,
  routines,
  work,
  onOpenTask,
  onRequestChanges,
  onOpenPreview,
  onOpenOutside,
  onPick,
  reach,
  onChangeModel,
}: {
  /** One sentence above the conversation, such as why a link led here. */
  readonly notice: string | undefined;
  /** `first` and `new`: nobody wrote yet, to the Bot or in this conversation. */
  readonly shows: "main" | "first" | "side" | "new";
  readonly timelineRef: RefObject<BotTimelineHandle | null>;
  readonly linked: string | undefined;
  readonly items: readonly BotConversationItem[];
  readonly activeTurn: ActiveBotTurn | null;
  /** What the turn of a Side conversation waits for, while the shared slots of the Bot are taken. */
  readonly waits: BotTurnWait | undefined;
  readonly failedSummary: FailedSummary | undefined;
  readonly conversation: BotConversationStore;
  readonly bot: BotSummary;
  readonly cardsById: ReadonlyMap<string, BotDecisionCardView>;
  readonly memory: TimelineMemory;
  readonly environmentId: string;
  /** The messages of the Main conversation that this device has not loaded yet. */
  readonly earlier: {
    readonly has: boolean;
    readonly loading: boolean;
    readonly load: () => Promise<void>;
  };
  readonly routines: RoutineReports;
  /** The work of this conversation. The terminals that the Bot was lent are in the Main conversation. */
  readonly work: Pick<WorkCards, "lend" | "rows" | "tasks">;
  readonly onPick: (idea: string) => void;
  readonly reach: AttachmentReach;
  readonly onChangeModel: () => void;
} & Pick<ComponentProps<typeof BotChatTimeline>, "outgoing" | "onEditMessage" | "onRetryCard"> &
  Pick<WorkCards, "onOpenTask" | "onRequestChanges" | "onOpenPreview" | "onOpenOutside">) {
  const wrote = outgoing.messages.length > 0;
  if (shows === "new" && !wrote) return <BotNewConversationPage bot={bot} />;
  const main = shows === "main" || shows === "first";
  const { has, loading, load } = main ? earlier : NO_EARLIER;
  return (
    <>
      {notice && (
        <p role="status" className="m-0 px-5 py-2 text-body text-fg-muted">
          {notice}
        </p>
      )}
      {shows === "first" && !wrote ? (
        <BotFirstPage bot={bot} onPick={onPick} />
      ) : (
        <BotChatTimeline
          timelineRef={timelineRef}
          linked={linked}
          items={items}
          outgoing={outgoing}
          onEditMessage={onEditMessage}
          onRetryCard={onRetryCard}
          {...(main && { routines })}
          // A Local Task is told in the conversation in which the owner asked for it.
          taskCards={
            <BotWorkCards
              botName={bot.name}
              {...work}
              linked={linked}
              onOpenTask={onOpenTask}
              onRequestChanges={onRequestChanges}
              onOpenPreview={onOpenPreview}
              onOpenOutside={onOpenOutside}
            />
          }
          onOpenTask={onOpenTask}
          activeTurn={activeTurn}
          waits={waits}
          failedSummary={failedSummary}
          conversation={conversation}
          bot={bot}
          cardsById={cardsById}
          memory={memory}
          environmentId={environmentId}
          hasEarlierMessages={has}
          loadingEarlier={loading}
          onLoadEarlier={load}
          onOpenOutside={onOpenOutside}
          reach={reach}
          onChangeModel={onChangeModel}
        />
      )}
    </>
  );
}

import { getRoutineConversation } from "@sigo/bots/client";
import { botReplyText, type BotDecisionCardView } from "@sigo/bots/contract";
import { queryKeys } from "@sigo/state/react";
import { useQuery } from "@tanstack/react-query";

import { ReplyMarkdown } from "../../ui/code/reply-markdown.tsx";
import { BotAskCard } from "../bots/bot-ask-card.tsx";
import { BotChatFailed, BotChatLoading } from "../bots/bot-chat-gate.tsx";
import type { BotHomeLocalTasks } from "../bots/bot-home-panel.tsx";
import { BotTimeline } from "../bots/bot-timeline.tsx";
import type { OpenRoutine } from "./routine-detail.tsx";
import { clockTime } from "./routine-history.tsx";

export function RoutineConversation({
  selection,
  bot,
  target,
  online,
  cards,
  onShow,
}: {
  readonly selection: OpenRoutine;
  readonly bot: { id: string; name: string };
  readonly target: BotHomeLocalTasks["target"];
  readonly online: boolean;
  readonly cards: readonly BotDecisionCardView[];
  readonly onShow: () => void;
}) {
  const { hit, name } = selection;
  const { conversationId } = hit;
  const transcript = useQuery({
    queryKey: queryKeys.environment(
      target.environmentKey,
      "bots",
      bot.id,
      "routine",
      conversationId,
    ),
    queryFn: ({ signal }) => getRoutineConversation(target.rpc, bot.id, conversationId, signal),
    enabled: online,
    refetchInterval: (query) => (query.state.data?.activeTurn ? 2000 : 15000),
  });
  const reason = hit.manual
    ? "Started by you"
    : hit.createdAt - hit.scheduledFor >= 60000
      ? "Was due at " + clockTime(hit.scheduledFor)
      : hit.triggerSummary;
  if (online && transcript.isPending) return <BotChatLoading />;
  if (online && transcript.isError)
    return (
      <BotChatFailed
        failure={{ title: "Could not read this conversation", retryable: true }}
        onRetry={() => void transcript.refetch()}
      />
    );
  const items = transcript.data?.items ?? [];
  const thread = cards.filter(
    (card) => card.botId === bot.id && card.conversationId === conversationId,
  );
  function cardView(card: BotDecisionCardView) {
    return (
      <fieldset key={card.id} disabled className="m-0 min-w-0 border-0 p-0">
        <BotAskCard
          environmentId={target.environmentId}
          bot={bot}
          card={card}
          keys={false}
          pending={card.status === "pending"}
          onAnswer={() => undefined}
        />
      </fieldset>
    );
  }
  return (
    <BotTimeline>
      <div className="text-label text-fg-muted">
        {clockTime(hit.createdAt)} &middot;{" "}
        <button
          type="button"
          onClick={onShow}
          className="cursor-pointer border-0 bg-transparent p-0 text-label text-fg hover:underline"
        >
          {name}
        </button>{" "}
        &middot; {reason}
      </div>
      {!online && <div role="status">Computer offline</div>}
      {items.map((item) => {
        if (item.kind === "assistant_message")
          return (
            <div key={item.id} data-slot="bot-assistant-message">
              <ReplyMarkdown text={botReplyText(item.parts)} />
            </div>
          );
        if (item.kind === "decision_card") {
          const card = thread.find((c) => c.id === item.cardId);
          return card ? cardView(card) : null;
        }
        if (item.kind === "user_message" && item.turnId !== hit.turnId)
          return (
            <div
              className="self-end rounded-bubble bg-fill-regular px-4 py-2.5 text-body-xl whitespace-pre-wrap text-fg"
              key={item.id}
            >
              {item.text}
            </div>
          );
        return null;
      })}
      {thread
        .filter(
          (card) => !items.some((item) => item.kind === "decision_card" && item.cardId === card.id),
        )
        .map(cardView)}
      {transcript.data?.activeTurn && <p role="status">{bot.name} is working on it</p>}
    </BotTimeline>
  );
}

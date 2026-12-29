import type { BotDecisionAnswer, BotDecisionCardView } from "@sigo/bots/contract";
import { useRoutineConversation } from "@sigo/bots/headless";
import { clockTime, dayLabel } from "@sigo/routines/headless";
import type { SkillSummary } from "@sigo/skills/contract";
import { useState } from "react";

import { MessageComposer, toast } from "../../ui/index.ts";
import { useNow } from "../../ui/lib/clock.tsx";
import { BotAskCard } from "../bots/bot-ask-card.tsx";
import { BotSkillActions } from "../bots/bot-chat-composer.tsx";
import { BotChatFailed, BotChatLoading } from "../bots/bot-chat-gate.tsx";
import type { BotBlock } from "../bots/bot-chat-top.tsx";
import type { BotHomeLocalTasks } from "../bots/bot-home-panel.tsx";
import { BotReplyBody } from "../bots/bot-reply-body.tsx";
import { BotTimeline } from "../bots/bot-timeline.tsx";
import { BotUserMessage } from "../bots/bot-user-message.tsx";
import type { OpenRoutine } from "./routine-detail.tsx";

export function RoutineConversation({
  selection,
  bot,
  target,
  online,
  computerName,
  cards,
  onShow,
  skills,
  onAnswer,
  block,
  modelReady,
  answering,
}: {
  readonly skills: readonly SkillSummary[];
  readonly selection: OpenRoutine;
  readonly bot: { id: string; name: string };
  readonly target: BotHomeLocalTasks["target"];
  readonly online: boolean;
  readonly computerName: string;
  readonly cards: readonly BotDecisionCardView[];
  readonly onAnswer: (card: BotDecisionCardView, answer: BotDecisionAnswer) => void;
  readonly block: BotBlock | undefined;
  readonly modelReady: boolean;
  readonly answering: boolean;
  readonly onShow: () => void;
}) {
  const { hit, name } = selection;
  const { conversationId } = hit;
  const [draft, setDraft] = useState("");
  const { transcript, send, stop } = useRoutineConversation(
    target,
    bot.id,
    conversationId,
    online,
    () => "web_" + crypto.randomUUID(),
  );
  const blocked =
    block === "quota"
      ? "Wait for the allowance to reset."
      : block === "paused"
        ? "Resume " + bot.name + " first."
        : !modelReady
          ? "Choose a model in Settings first."
          : undefined;
  const now = useNow();
  const active = transcript.data?.activeTurn;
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
      <BotAskCard
        key={card.id}
        environmentId={target.environmentId}
        bot={bot}
        card={card}
        keys={false}
        pending={answering || !online}
        onAnswer={(answer) => onAnswer(card, answer)}
      />
    );
  }
  return (
    <>
      <BotTimeline>
        <div className="flex flex-wrap items-center justify-center gap-0.5 text-label text-fg-subtle">
          <time>
            {dayLabel(hit.createdAt, now)}, {clockTime(hit.createdAt)}
          </time>
          <button
            type="button"
            onClick={onShow}
            className="-my-1 min-h-6 cursor-pointer rounded-row border-0 bg-transparent px-1.5 text-label font-medium text-fg-muted hover:bg-fill-hover hover:text-fg"
          >
            {name}
          </button>
          <span>{reason}</span>
        </div>

        {items.map((item) => {
          if (item.kind === "assistant_message")
            return (
              <div key={item.id} data-slot="bot-assistant-message">
                <BotReplyBody
                  item={item}
                  botName={bot.name}
                  reach={{ target, online, computerName }}
                />
              </div>
            );
          if (item.kind === "decision_card") {
            const card = thread.find((c) => c.id === item.cardId);
            return card ? cardView(card) : null;
          }
          if (item.kind === "system_notice")
            return (
              <p key={item.id} className="m-0 text-label text-fg-subtle">
                {item.text}
              </p>
            );
          if (
            item.kind === "user_message" &&
            !(item.turnId === hit.turnId && !item.steered && !item.replyToCardId)
          )
            return (
              <BotUserMessage
                key={item.id}
                item={item}
                botName={bot.name}
                reach={{ target, online, computerName }}
              />
            );
          return null;
        })}
        {thread
          .filter(
            (card) =>
              !items.some((item) => item.kind === "decision_card" && item.cardId === card.id),
          )
          .map(cardView)}
        {active && (
          <p role="status" className="m-0 text-label text-fg-muted">
            {bot.name} is working on it
          </p>
        )}
      </BotTimeline>
      <div className="mx-auto box-border flex w-full max-w-180 flex-none flex-col gap-2 px-5 pt-1 pb-5">
        {(!online || blocked) && <div role="status">{online ? blocked : "Computer offline"}</div>}
        <MessageComposer
          name={bot.name}
          placeholder={`Reply to ${bot.name} about this`}
          actions={<BotSkillActions skills={skills} draft={draft} onDraftChange={setDraft} />}
          value={draft}
          onValueChange={setDraft}
          sendDisabled={!online || Boolean(blocked) || send.isPending}
          onSend={(text) =>
            send.mutate(text, {
              onError: () => {
                setDraft((current) => current || text);
                toast.error("Not sent. Try again.");
              },
            })
          }
          stopping={stop.isPending}
          onStop={
            online && active
              ? () =>
                  stop.mutate(active.turnId, {
                    onError: () => toast.error("Could not stop the Bot. Try again."),
                  })
              : undefined
          }
        />
      </div>
    </>
  );
}

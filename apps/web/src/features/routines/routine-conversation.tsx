import type { BotConversationStore } from "@sigo/bots/client";
import {
  isToldByMessage,
  lastPictureMessage,
  messageDelivery,
  messageKey,
  outgoingDelivery,
  withOutgoing,
  type BotDecisionAnswer,
  type BotDecisionCardView,
  type BotMessageInput,
} from "@sigo/bots/contract";
import { messageAct, useOwnerConversation } from "@sigo/bots/headless";
import { withTextBack } from "@sigo/conversations/client";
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
import { BotMessageImagesArea, messageFieldImages } from "../bots/bot-message-images.tsx";
import { BotReplyBody } from "../bots/bot-reply-body.tsx";
import { BotTimeline } from "../bots/bot-timeline.tsx";
import { BotUserMessage } from "../bots/bot-user-message.tsx";
import { newOperationId } from "../bots/bots-api.ts";
import { MessageSight } from "../bots/message-sight.tsx";
import type { OpenRoutine } from "./routine-detail.tsx";

export function RoutineConversation({
  selection,
  bot,
  target,
  conversation,
  online,
  cards,
  onShow,
  onChangeModel,
  computerName,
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
  /** The conversation state of the Bot's page. This conversation shows through it. */
  readonly conversation: BotConversationStore;
  readonly online: boolean;
  readonly cards: readonly BotDecisionCardView[];
  readonly onAnswer: (card: BotDecisionCardView, answer: BotDecisionAnswer) => void;
  readonly block: BotBlock | undefined;
  readonly modelReady: boolean;
  readonly answering: boolean;
  readonly onShow: () => void;
  readonly onChangeModel: () => void;
  readonly computerName: string;
}) {
  const { hit, name } = selection;
  const { conversationId } = hit;
  const [draft, setDraft] = useState("");
  const { content, loading, failed, retry, outgoing, stop } = useOwnerConversation(
    target,
    bot.id,
    conversation,
    { id: conversationId, source: "own" },
    { online, newOperationId },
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
  const active = content?.activeTurn;
  const reason = hit.manual
    ? "Started by you"
    : hit.createdAt - hit.scheduledFor >= 60000
      ? "Was due at " + clockTime(hit.scheduledFor)
      : hit.triggerSummary;
  if (loading) return <BotChatLoading />;
  if (failed)
    return (
      <BotChatFailed
        failure={{ title: "Could not read this conversation", retryable: true }}
        onRetry={retry}
      />
    );
  const items = content?.items ?? [];
  const withPicture = lastPictureMessage(items);
  const reach = { target, online, computerName };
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
  const giveBack = (text: string) => setDraft((current) => withTextBack(current, text));
  const act = messageAct({
    outgoing,
    onEdit: giveBack,
    onRetryCard: (card) => onAnswer(card, { decision: "retry" }),
    onChangeModel,
  });
  async function say(message: BotMessageInput) {
    const outcome = await outgoing.say(message);
    if (outcome === "attachments_gone") {
      giveBack(message.text);
      toast.error("Not sent. Try again.");
    }
    return outcome;
  }
  return (
    <BotMessageImagesArea
      place={{ target, botId: bot.id, conversationId }}
      environmentId={target.environmentId}
      botName={bot.name}
      computerName={computerName}
      online={online}
    >
      {(images) => (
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

            {withOutgoing(items, outgoing.messages).map((item) => {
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
              if (item.kind === "assistant_message")
                return (
                  <div key={item.id} data-slot="bot-assistant-message">
                    <BotReplyBody item={item} botName={bot.name} reach={reach} />
                  </div>
                );
              if (item.kind === "decision_card") {
                const card = thread.find((c) => c.id === item.cardId);
                return card && !isToldByMessage(card) ? cardView(card) : null;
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
                    key={messageKey(item)}
                    item={item}
                    delivery={messageDelivery(item, items, thread, active)}
                    botName={bot.name}
                    onAction={(action) =>
                      act.delivered(messageDelivery(item, items, thread, active), action)
                    }
                    answering={Boolean(active)}
                    botId={bot.id}
                    reach={reach}
                    sight={
                      item.id === withPicture && (
                        <MessageSight reach={reach} bot={bot} onChangeModel={onChangeModel} />
                      )
                    }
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
            {(!online || blocked) && (
              <div role="status">{online ? blocked : "Computer offline"}</div>
            )}
            <MessageComposer
              name={bot.name}
              placeholder={`Reply to ${bot.name} about this`}
              actions={<BotSkillActions skills={skills} draft={draft} onDraftChange={setDraft} />}
              value={draft}
              onValueChange={setDraft}
              sendDisabled={!online || Boolean(blocked)}
              images={messageFieldImages(images, {
                botName: bot.name,
                online,
                answers: false,
                onChangeModel,
              })}
              onSend={(text) => {
                if (!images.some) return void say({ text });
                void images.send(text, () => setDraft(""), say);
                return "waits";
              }}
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
      )}
    </BotMessageImagesArea>
  );
}

import type { BotConversationStore } from "@sigo/bots/client";
import {
  beforeItWaits,
  isStoppedReply,
  lastPictureMessage,
  messageDelivery,
  messageKey,
  routineCards,
  timelineItems,
  toldActivity,
  withdrawnCard,
  withOutgoing,
  type BotDecisionAnswer,
  type BotDecisionCardView,
  type BotMessageInput,
  type MessageWait,
} from "@sigo/bots/contract";
import {
  messageAct,
  useOwnerConversation,
  useWaitingMessages,
  useTurnProgress,
} from "@sigo/bots/headless";
import { withTextBack } from "@sigo/conversations/client";
import { clockTime, dayLabel } from "@sigo/routines/headless";
import type { SkillSummary } from "@sigo/skills/contract";
import { useRef, useState } from "react";

import { MessageComposer, toast } from "../../ui/index.ts";
import { useNow } from "../../ui/lib/clock.tsx";
import { usePersonLooks } from "../../ui/lib/person-looks.ts";
import { BotAskCard } from "../bots/bot-ask-card.tsx";
import { BotSkillActions } from "../bots/bot-chat-composer.tsx";
import { BotChatFailed, BotChatLoading } from "../bots/bot-chat-gate.tsx";
import type { BotBlock } from "../bots/bot-chat-top.tsx";
import type { BotHomeLocalTasks } from "../bots/bot-home-panel.tsx";
import { BotMemoryLines, type TimelineMemory } from "../bots/bot-memory-lines.tsx";
import { BotMessageImagesArea, messageFieldImages } from "../bots/bot-message-images.tsx";
import { BotReplyBody } from "../bots/bot-reply-body.tsx";
import { BotTimeline } from "../bots/bot-timeline.tsx";
import { BotUserMessage } from "../bots/bot-user-message.tsx";
import { aboutEditing, INSTEAD_OF_OLD, StillWantedNotice } from "../bots/bot-waiting-field.tsx";
import { newOperationId } from "../bots/bots-api.ts";
import { useKeepingDevice } from "../bots/keeping-device.ts";
import { MessageSight } from "../bots/message-sight.tsx";
import type { FindLinkedMessage } from "../bots/use-bot-page-links.ts";
import type { OpenRoutine } from "./routine-detail.tsx";

export function RoutineConversation({
  selection,
  bot,
  target,
  conversation,
  online,
  cards,
  memory,
  message,
  onShow,
  onChangeModel,
  onStartFresh,
  computerName,
  waitsFor,
  skills,
  onAnswer,
  block,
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
  readonly answering: boolean;
  readonly memory: TimelineMemory;
  /** The message in here that a link leads to. */
  readonly message?: FindLinkedMessage | undefined;
  readonly onShow: () => void;
  readonly onChangeModel: () => void;
  /** Asks whether the Bot forgets the conversation of this card, which is full. */
  readonly onStartFresh: (card: BotDecisionCardView) => void;
  readonly computerName: string;
  /** What keeps a message on this device while the computer is away. */
  readonly waitsFor: MessageWait;
}) {
  const { hit, name } = selection;
  const { conversationId } = hit;
  const [draft, setDraft] = useState("");
  const { content, loading, failed, retry, outgoing, stop } = useOwnerConversation(
    target,
    bot.id,
    conversation,
    { id: conversationId, source: "own" },
    { online, waitsFor, newOperationId, reading: usePersonLooks() },
  );
  const input = useRef<HTMLTextAreaElement>(null);
  const waiting = useWaitingMessages(outgoing.waiting, {
    conversation: conversationId,
    computerName,
    draft,
    onDraftChange: setDraft,
    onWrite: () => input.current?.focus(),
    onProblem: (text) => toast.error(text),
  });
  const { question } = waiting;
  // A paused Bot, or one without a model, keeps the message until it can answer.
  const blocked = block === "quota" ? "Wait for the allowance to reset." : undefined;
  const device = useKeepingDevice();
  const now = useNow();
  const active = content?.activeTurn;
  const progress = useTurnProgress(conversation, active?.turnId);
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
  const shownCards = routineCards(thread, items, hit.turnId);
  const shown = timelineItems(items, {
    cards: shownCards,
    isCanceled: waiting.isCanceled,
    routineTurn: hit.turnId,
  });
  const retryCard = (card: BotDecisionCardView) => onAnswer(card, { decision: "retry" });
  function cardView(card: BotDecisionCardView) {
    return (
      <BotAskCard
        key={card.id}
        environmentId={target.environmentId}
        bot={bot}
        card={card}
        keys={false}
        pending={answering || !online}
        onUseAnotherModel={onChangeModel}
        onStartFresh={() => onStartFresh(card)}
        onAnswer={(answer) => onAnswer(card, answer)}
      />
    );
  }
  const giveBack = (text: string) => setDraft((current) => withTextBack(current, text));
  const act = messageAct({
    outgoing,
    waiting: waiting.act,
    onRetryCard: retryCard,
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
          <BotTimeline message={message?.(items, online)}>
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

            {withOutgoing(shown, outgoing.messages).map((item) => {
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
              if (item.kind === "assistant_message") {
                const again = online && !answering ? withdrawnCard(item, thread) : undefined;
                return (
                  <div
                    key={item.id}
                    data-slot="bot-assistant-message"
                    data-message={item.seq}
                    tabIndex={-1}
                    className="outline-none"
                  >
                    <BotReplyBody
                      item={item}
                      botName={bot.name}
                      reach={reach}
                      stopped={isStoppedReply(item, items[items.indexOf(item) + 1])}
                      onTryAgain={again && (() => retryCard(again))}
                    />
                  </div>
                );
              }
              if (item.kind === "activity_summary")
                return (
                  <BotMemoryLines
                    key={item.id}
                    receipts={toldActivity(item.entries).remembered}
                    memory={memory}
                  />
                );
              if (item.kind === "decision_card") {
                const card = shownCards.find((c) => c.id === item.cardId);
                return card ? cardView(card) : null;
              }
              if (item.kind === "system_notice")
                return (
                  <p key={item.id} className="m-0 text-label text-fg-subtle">
                    {item.text}
                  </p>
                );
              if (item.kind === "user_message" || item.kind === "canceled_message") {
                const key = messageKey(item);
                const delivery = messageDelivery(item, items, thread, waiting.find(key), progress);
                return (
                  <BotUserMessage
                    key={key}
                    item={item}
                    delivery={delivery}
                    botName={bot.name}
                    onAction={(action) => act.delivered(item, delivery, action)}
                    shows={waiting.find(key) ? waiting.shows(key) : undefined}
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
              }
              return null;
            })}
            {shownCards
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
            {(online ? blocked : !outgoing.waiting.list.length || images.some) && (
              <div role="status">
                {online
                  ? blocked
                  : beforeItWaits(waitsFor, { computerName, device, files: images.some })}
              </div>
            )}
            <MessageComposer
              inputRef={input}
              name={bot.name}
              top={question && <StillWantedNotice question={question} />}
              about={aboutEditing(waiting)}
              placeholder={question ? INSTEAD_OF_OLD : `Reply to ${bot.name} about this`}
              actions={
                <BotSkillActions
                  skills={skills}
                  draft={waiting.draft}
                  onDraftChange={waiting.onDraftChange}
                />
              }
              value={waiting.draft}
              onValueChange={waiting.onDraftChange}
              sendDisabled={!waiting.editing && (online ? Boolean(blocked) : images.some)}
              images={
                waiting.editing
                  ? undefined
                  : messageFieldImages(images, {
                      botName: bot.name,
                      online,
                      answers: false,
                      onChangeModel,
                    })
              }
              onSend={(text) => {
                const how = { asked: question !== undefined, withFiles: images.some };
                if (waiting.take(text, how)) return "waits";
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

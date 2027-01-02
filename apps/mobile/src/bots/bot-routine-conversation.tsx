import type { BotConversationStore } from "@sigo/bots/client";
import {
  beforeItWaits,
  botReplyText,
  formatBotRelativeTime,
  isToldByMessage,
  lastPictureMessage,
  messageDelivery,
  messageKey,
  toldActivity,
  withdrawnText,
  withOutgoing,
  type BotDecisionCardView,
  type BotDecisionAnswer,
  type BotMessageInput,
  type BotPlace,
  type MessageWait,
} from "@sigo/bots/contract";
import {
  messageAct,
  useOwnerConversation,
  useWaitingMessages,
  type BotActionTarget,
  useTurnProgress,
} from "@sigo/bots/headless";
import { withTextBack } from "@sigo/conversations/client";
import type { RoutineHit } from "@sigo/routines/contract";
import { clockTime } from "@sigo/routines/headless";
import { randomUUID } from "expo-crypto";
import { useRef, useState, type ComponentProps, type ReactNode } from "react";
import {
  Pressable,
  ScrollView,
  Text,
  View,
  type ScrollViewInstance,
  type TextInputInstance,
} from "react-native";

import { mobileDeviceLabel } from "../environment/device-label.ts";
import { useBotDraft, type BotDraftTarget } from "../terminal-drafts.ts";
import { BotDecisionCard, Button, Skeleton, SkeletonList, WorkingText } from "../ui/index.ts";
import { ChatBottomCard } from "../ui/patterns/chat-thread/ChatBottomCard.tsx";
import { ChatField, ChatFieldAttach } from "../ui/patterns/chat-thread/ChatField.tsx";
import {
  BotAttachments,
  BotAttachmentsProvider,
  BotSkippedAttachments,
} from "./bot-attachments.tsx";
import { HomeText } from "./bot-home-parts.tsx";
import { BotMemoryLines } from "./bot-memory-lines.tsx";
import { BotOwnerMessage } from "./bot-owner-message.tsx";
import { BotPictureTray } from "./bot-picture-tray.tsx";
import { BotReplyBubble, BotWithdrawnReply } from "./bot-reply-bubble.tsx";
import { routineTime } from "./bot-routine-list.tsx";
import { BotSight } from "./bot-sight.tsx";
import { EditingMessage, INSTEAD_OF_OLD, StillWantedNote } from "./bot-waiting-field.tsx";
import { keepingDevice } from "./keeping-device.ts";
import { LinkedRow, LinkedScrollContext, useLinkedMessage } from "./linked-message.tsx";
import { ATTACHMENTS_GONE } from "./use-bot-chat-handlers.ts";
import { useBotPictures } from "./use-bot-pictures.ts";
import { useForeground } from "./use-foreground.ts";

export interface RoutineSelection {
  readonly hit: RoutineHit;
  readonly name: string;
}

export function BotRoutineConversation({
  target,
  bot,
  hit,
  name,
  online,
  now,
  computer,
  cards,
  onShow,
  onAnswer,
  answering,
  blocked,
  problem,
  conversation,
  draftTarget,
  waitsFor,
  onChangeModel,
  memory,
  link,
}: RoutineSelection & {
  readonly target: BotActionTarget;
  /** The conversation state of the Bot's page. This conversation shows through it. */
  readonly conversation: BotConversationStore;
  readonly draftTarget: BotDraftTarget;
  /** What keeps a message on this phone while the computer is away. */
  readonly waitsFor: MessageWait;
  readonly onChangeModel: () => void;
  /** The message in here that a link leads to. */
  readonly link?: BotPlace | undefined;
  readonly memory: Omit<ComponentProps<typeof BotMemoryLines>, "receipts">;
  readonly bot: { name: string; id: string };
  readonly computer: string;
  readonly now: number;
  readonly online: boolean;
  readonly cards: readonly BotDecisionCardView[];
  readonly onShow: () => void;
  readonly onAnswer: (card: BotDecisionCardView, answer: BotDecisionAnswer) => void;
  readonly answering: boolean;
  readonly blocked?: string | undefined;
  readonly problem?: string | undefined;
}) {
  const { conversationId } = hit;
  const { content, loading, failed, retry, outgoing, stop } = useOwnerConversation(
    target,
    bot.id,
    conversation,
    { id: conversationId, source: "own" },
    { online, waitsFor, newOperationId: randomUUID, reading: useForeground() },
  );
  const place = { ...draftTarget, conversationId, ofRoutine: true };
  const [draft, setDraft] = useBotDraft(place);
  const pictures = useBotPictures({ target, place, computerName: computer, live: online });
  const [notSent, setNotSent] = useState("");
  const active = content?.activeTurn;
  const progress = useTurnProgress(conversation, active?.turnId);
  const items = content?.items ?? [];
  const withPicture = lastPictureMessage(items);
  const scroll = useRef<ScrollViewInstance>(null);
  const lit = useLinkedMessage(link, { items: content?.items, settled: online, say: setNotSent });
  const thread = cards.filter(
    (card) => card.botId === bot.id && card.conversationId === conversationId,
  );
  const reason = hit.manual
    ? "Started by you"
    : hit.createdAt - hit.scheduledFor >= 60000
      ? "Was due at " + clockTime(hit.scheduledFor)
      : hit.triggerSummary;
  const input = useRef<TextInputInstance>(null);
  const waiting = useWaitingMessages(outgoing.waiting, {
    conversation: conversationId,
    computerName: computer,
    draft,
    onDraftChange: setDraft,
    onWrite: () => input.current?.focus(),
    onProblem: setNotSent,
  });
  const { editing, question } = waiting;
  const words = waiting.draft.trim();
  const some = pictures.some && !editing;
  const ready = online ? !blocked && !!content && !pictures.waiting : !some;
  const canSend = (editing || ready) && (words !== "" || some);

  const giveBack = (text: string) => setDraft((current) => withTextBack(current, text));
  const act = messageAct({
    outgoing,
    waiting: waiting.act,
    onRetryCard: (card) => onAnswer(card, { decision: "retry" }),
    onChangeModel,
  });
  const reach = { botId: bot.id, botName: bot.name, computerName: computer, online };

  async function say(message: BotMessageInput) {
    const outcome = await outgoing.say(message);
    if (outcome === "attachments_gone") {
      giveBack(message.text);
      setNotSent(ATTACHMENTS_GONE);
    }
    return outcome;
  }

  function cardView(card: BotDecisionCardView) {
    return (
      <BotDecisionCard
        key={card.id}
        card={card}
        currentDeviceLabel={mobileDeviceLabel().name}
        when={formatBotRelativeTime(card.settledAt ?? card.createdAt, now)}
        botName={bot.name}
        pending={!online || answering}
        offlineComputer={online ? undefined : computer}
        onAnswer={(answer) => {
          if (online && !answering) onAnswer(card, answer);
        }}
      />
    );
  }
  const rows = withOutgoing(items, outgoing.messages);
  function rowOf(item: (typeof rows)[number]): ReactNode {
    if (item.kind === "outgoing")
      return (
        <BotOwnerMessage
          key={item.id}
          item={item.message}
          delivery={outgoing.deliveryOf(item.message)}
          shows={waiting.shows(item.id)}
          onAction={(action) => act.outgoing(item.message, action)}
          {...reach}
        />
      );
    if (item.kind === "canceled_message" && !waiting.isCanceled(messageKey(item))) return null;
    if (item.kind === "user_message" || item.kind === "canceled_message") {
      const delivery = messageDelivery(
        item,
        items,
        thread,
        waiting.find(messageKey(item)),
        progress,
      );
      return item.turnId === hit.turnId && !item.steered && !item.replyToCardId ? null : (
        <BotOwnerMessage
          key={messageKey(item)}
          item={item}
          delivery={delivery}
          onAction={(action) => act.delivered(item, delivery, action)}
          shows={waiting.find(messageKey(item)) ? waiting.shows(messageKey(item)) : undefined}
          answering={Boolean(active)}
          {...reach}
          sight={
            item.id === withPicture && (
              <BotSight
                place="message"
                target={target}
                botId={bot.id}
                botName={bot.name}
                live={online}
                onChangeModel={onChangeModel}
              />
            )
          }
        />
      );
    }
    if (item.kind === "assistant_message")
      return (
        <View key={item.id} className="gap-1.5">
          <BotAttachments
            attachments={item.attachments}
            botId={item.botId}
            conversationId={item.conversationId}
            side="start"
          />
          {withdrawnText(item) ? (
            <BotWithdrawnReply
              text={withdrawnText(item)}
              botName={bot.name}
              onTryAgain={undefined}
            />
          ) : (
            <BotReplyBubble text={botReplyText(item.parts)} />
          )}
          <BotSkippedAttachments
            skipped={item.skippedAttachments}
            botName={bot.name}
            side="start"
          />
        </View>
      );
    // A Routine that has nothing to report still says what it changed in Memory.
    if (item.kind === "activity_summary")
      return (
        <BotMemoryLines
          key={item.id}
          {...memory}
          receipts={toldActivity(item.entries).remembered}
        />
      );
    if (item.kind === "system_notice") return <HomeText key={item.id}>{item.text}</HomeText>;
    if (item.kind === "decision_card") {
      const card = thread.find((c) => c.id === item.cardId);
      return card && !isToldByMessage(card) ? cardView(card) : null;
    }
    return null;
  }
  return (
    <LinkedScrollContext value={scroll}>
      <BotAttachmentsProvider
        target={target}
        live={online}
        botName={bot.name}
        computerName={computer}
        items={items}
      >
        <View className="flex-1 bg-surface-canvas">
          <ScrollView
            ref={scroll}
            contentInsetAdjustmentBehavior="automatic"
            keyboardShouldPersistTaps="handled"
            contentContainerClassName="gap-[20px] p-[20px]"
          >
            <Pressable
              accessibilityRole="button"
              accessibilityLabel={"Open " + name}
              onPress={onShow}
              className="min-h-12 justify-center"
            >
              <Text className="text-center text-label text-fg-muted">
                {routineTime(hit.createdAt, now)}
                {"  "}
                <Text className="font-semibold">{name}</Text>
                {"  "}
                {reason}
              </Text>
            </Pressable>
            {loading && (
              <SkeletonList
                count={3}
                accessibilityLabel="Loading the conversation"
                className="gap-[14px]"
                renderItem={({ index }) => (
                  <Skeleton
                    className={`h-[14px] rounded-[7px] ${["w-[92%]", "w-[84%]", "w-[48%]"][index]}`}
                  />
                )}
              />
            )}
            {failed && <Button onPress={retry}>Try loading the conversation again</Button>}
            {rows.map((item) => {
              const row = rowOf(item);
              return (
                row && (
                  <LinkedRow key={item.id} lit={"seq" in item && item.seq === lit}>
                    {row}
                  </LinkedRow>
                )
              );
            })}
            {thread
              .filter(
                (card) =>
                  !items.some((item) => item.kind === "decision_card" && item.cardId === card.id),
              )
              .map(cardView)}
            {active && <WorkingText>{bot.name + " is working on it"}</WorkingText>}
          </ScrollView>
          <ChatBottomCard
            upper={
              editing ? (
                <EditingMessage onClear={waiting.stopEditing} />
              ) : question ? (
                <StillWantedNote question={question} typing={false} />
              ) : null
            }
            problem={
              (online ? (blocked ?? problem) : undefined) ??
              (notSent || (stop.isError ? "Not stopped. Try again." : undefined))
            }
          >
            {!online && !editing && (outgoing.waiting.list.length === 0 || some) && (
              <Text
                accessibilityLiveRegion="polite"
                className="px-[18px] pt-[14px] text-body text-fg-muted"
              >
                {beforeItWaits(waitsFor, {
                  computerName: computer,
                  device: keepingDevice(),
                  files: some,
                })}
              </Text>
            )}
            <ChatField
              inputRef={input}
              value={waiting.draft}
              onChangeText={waiting.onDraftChange}
              placeholder={question ? INSTEAD_OF_OLD : "Reply to " + bot.name + " about this"}
              canSend={canSend}
              onSend={() => {
                if (!canSend) return;
                setNotSent("");
                const how = { asked: question !== undefined, withFiles: some };
                if (waiting.take(words, how)) return;
                void pictures.send(words, () => setDraft(""), say);
              }}
              locked={pictures.waiting}
              leading={!editing && <ChatFieldAttach files onAdd={pictures.add} />}
              pictures={
                !editing && (
                  <BotPictureTray
                    items={pictures.items}
                    live={online}
                    waiting={pictures.waiting}
                    problem={pictures.problem}
                    sight={
                      <BotSight
                        place="field"
                        target={target}
                        botId={bot.id}
                        botName={bot.name}
                        live={online}
                        onChangeModel={onChangeModel}
                      />
                    }
                    onRemove={pictures.remove}
                    onRetry={pictures.retry}
                  />
                )
              }
              onStop={
                online && active && !words && !pictures.some && !stop.isPending
                  ? () => stop.mutate(active.turnId)
                  : undefined
              }
            />
            {pictures.sheet}
          </ChatBottomCard>
        </View>
      </BotAttachmentsProvider>
    </LinkedScrollContext>
  );
}

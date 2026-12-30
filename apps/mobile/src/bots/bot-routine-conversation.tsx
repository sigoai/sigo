import { messageOutcome, type BotConversationStore } from "@sigo/bots/client";
import {
  botReplyText,
  formatBotRelativeTime,
  lastPictureMessage,
  type BotDecisionCardView,
  type BotDecisionAnswer,
  type BotMessageInput,
} from "@sigo/bots/contract";
import { useOwnerConversation, type BotActionTarget } from "@sigo/bots/headless";
import type { RoutineHit } from "@sigo/routines/contract";
import { clockTime } from "@sigo/routines/headless";
import { randomUUID } from "expo-crypto";
import { useState } from "react";
import { Pressable, ScrollView, Text, View } from "react-native";

import { mobileDeviceLabel } from "../environment/device-label.ts";
import { useBotDraft, type BotDraftTarget } from "../terminal-drafts.ts";
import { BotDecisionCard, Button, Skeleton, SkeletonList, WorkingText } from "../ui/index.ts";
import { ChatBottomCard } from "../ui/patterns/chat-thread/ChatBottomCard.tsx";
import { ChatField, ChatFieldAttach } from "../ui/patterns/chat-thread/ChatField.tsx";
import { BotMarkdown } from "../ui/patterns/chat-thread/ChatMarkdown.tsx";
import {
  BotAttachments,
  BotAttachmentsProvider,
  BotSkippedAttachments,
} from "./bot-attachments.tsx";
import { BotOwnerMessage } from "./bot-chat-timeline.tsx";
import { HomeText } from "./bot-home-parts.tsx";
import { BotPictureTray } from "./bot-picture-tray.tsx";
import { routineTime } from "./bot-routine-list.tsx";
import { BotSight } from "./bot-sight.tsx";
import { messageNotSent } from "./use-bot-chat-handlers.ts";
import { useBotPictures } from "./use-bot-pictures.ts";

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
  onChangeModel,
}: RoutineSelection & {
  readonly target: BotActionTarget;
  /** The conversation state of the Bot's page. This conversation shows through it. */
  readonly conversation: BotConversationStore;
  readonly draftTarget: BotDraftTarget;
  readonly onChangeModel: () => void;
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
  const { content, loading, failed, retry, send, stop } = useOwnerConversation(
    target,
    bot.id,
    conversation,
    { id: conversationId, source: "own" },
    { online, newOperationId: randomUUID },
  );
  const place = { ...draftTarget, conversationId, ofRoutine: true };
  const [draft, setDraft] = useBotDraft(place);
  const pictures = useBotPictures({ target, place, computerName: computer, live: online });
  const [notSent, setNotSent] = useState("");
  const active = content?.activeTurn;
  const items = content?.items ?? [];
  const withPicture = lastPictureMessage(items);
  const thread = cards.filter(
    (card) => card.botId === bot.id && card.conversationId === conversationId,
  );
  const reason = hit.manual
    ? "Started by you"
    : hit.createdAt - hit.scheduledFor >= 60000
      ? "Was due at " + clockTime(hit.scheduledFor)
      : hit.triggerSummary;
  const words = draft.trim();
  const canSend =
    online &&
    !blocked &&
    !!content &&
    !send.isPending &&
    !pictures.waiting &&
    (words !== "" || pictures.some);

  const say = (message: BotMessageInput) =>
    messageOutcome(send.mutateAsync(message), (error) => {
      setDraft((current) => current || message.text);
      setNotSent(messageNotSent(error));
    });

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
  return (
    <BotAttachmentsProvider
      target={target}
      live={online}
      botName={bot.name}
      computerName={computer}
      items={items}
    >
      <View className="flex-1 bg-surface-grouped">
        <ScrollView
          contentInsetAdjustmentBehavior="automatic"
          keyboardShouldPersistTaps="handled"
          contentContainerClassName="gap-4 p-4"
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
          {items.map((item) => {
            if (item.kind === "user_message")
              return item.turnId === hit.turnId && !item.steered && !item.replyToCardId ? null : (
                <BotOwnerMessage
                  key={item.id}
                  item={item}
                  botName={bot.name}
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
            if (item.kind === "assistant_message")
              return (
                <View key={item.id} className="gap-1.5">
                  <BotAttachments
                    attachments={item.attachments}
                    botId={item.botId}
                    conversationId={item.conversationId}
                    side="start"
                  />
                  <BotMarkdown text={botReplyText(item.parts)} />
                  <BotSkippedAttachments
                    skipped={item.skippedAttachments}
                    botName={bot.name}
                    side="start"
                  />
                </View>
              );
            if (item.kind === "system_notice")
              return <HomeText key={item.id}>{item.text}</HomeText>;
            if (item.kind === "decision_card") {
              const card = thread.find((c) => c.id === item.cardId);
              return card ? cardView(card) : null;
            }
            return null;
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
          upper={null}
          problem={
            !online
              ? "Computer offline"
              : (blocked ??
                problem ??
                (notSent || (stop.isError ? "Not stopped. Try again." : undefined)))
          }
        >
          <ChatField
            value={draft}
            onChangeText={setDraft}
            placeholder={"Reply to " + bot.name + " about this"}
            canSend={canSend}
            onSend={() => {
              if (!canSend) return;
              setNotSent("");
              void pictures.send(words, () => setDraft(""), say);
            }}
            locked={pictures.waiting}
            leading={<ChatFieldAttach label="Add a picture or file" onPress={pictures.add} />}
            pictures={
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
  );
}

// Bot chat timeline: FlashList rows for messages, activity summaries, decision cards, and starters.
import {
  BOT_CONVERSATION_STARTERS,
  DEFAULT_GUARDRAILS_SUMMARY,
  formatBotRelativeTime,
  formatWorkedDuration,
  type BotConversationItem,
  type BotDecisionAnswer,
  type BotDecisionCardView,
} from "@sigo/bots/contract";
import { decisionTarget, type LivePreviewTarget } from "@sigo/bots/headless";
import type { TerminalReference } from "@sigo/terminals/contract";
import type { RefObject } from "react";
import { Pressable, Text, View } from "react-native";

import { mobileDeviceLabel } from "../environment/device-label.ts";
import { usePageScrolled } from "../page-header/use-page-scrolled.ts";
import { useThemeColors } from "../platform/theme/useThemeColors.ts";
import { BotDecisionCard, Button, Callout, Icon } from "../ui/index.ts";
import { FlashList, type FlashListRef } from "../ui/infra/flash-list/FlashList.ts";
import { BotMarkdown } from "../ui/patterns/chat-thread/ChatMarkdown.tsx";
import { BotLiveActivity, ActivitySummaryBlock } from "./bot-chat-activity.tsx";
import { botChatStyles as styles } from "./bot-chat-styles.ts";
import { DECISION_NOT_SENT, REPLY_NOT_SENT } from "./bot-delivery-copy.ts";
import { BotLendCards, type BotLendCardsProps } from "./bot-lend-cards.tsx";
import { BotLiveReply } from "./bot-live-reply.tsx";
import { BotLocalTaskCards, type LocalTaskCardsHandle } from "./bot-local-task-cards.tsx";
import type { ConnectorCards } from "./connectors/use-connector-cards.tsx";
import type { BotConversationActions } from "./use-bot-conversation.ts";
import { useLinkedDecisionScroll, type useBotTimelineScroll } from "./use-bot-timeline-scroll.ts";

export type BotTimelineItem =
  | BotConversationItem
  | { readonly kind: "starters"; readonly id: string }
  | { readonly kind: "live_reply"; readonly id: string; readonly turnId: string };

export const STARTER_ITEM: BotTimelineItem = { kind: "starters", id: "starters" };

const BotTimelineGap = () => <View className="h-3" />;

export interface BotChatTimelineScroll {
  readonly list: RefObject<FlashListRef<BotTimelineItem> | null>;
  readonly timeline: ReturnType<typeof useBotTimelineScroll>;
  readonly scrollProps: ReturnType<typeof usePageScrolled>["scrollProps"];
  readonly localTaskCards: RefObject<LocalTaskCardsHandle | null>;
}

export interface BotChatTimelineView {
  readonly items: readonly BotTimelineItem[];
  readonly decision?: string | undefined;
  readonly notice: string | null;
  /** Says that the Bot forgot what is above, until the next message. */
  readonly freshNotice: string | null;
  readonly bot: BotConversationActions["state"]["bot"];
  readonly now: number;
  readonly cardsById: ReadonlyMap<string, BotDecisionCardView>;
  readonly startersDisabled: boolean;
  readonly connectorCards: ConnectorCards;
}

export interface BotChatTimelineActions {
  readonly onSelectStarter: (starter: string) => void;
  readonly onOpenBotSettings: () => void;
  readonly onOpenOutside?: ((id: string) => void) | undefined;
  readonly onNotice: (notice: string | null) => void;
  readonly onOpenTerminal: (reference: TerminalReference, title?: string) => void;
  readonly onOpenPreview: (target: LivePreviewTarget) => void;
  readonly onShowLocalTask: (fromEnd: number) => void;
}

export function BotChatTimeline({
  scroll,
  conversation,
  view,
  actions,
  active,
  place,
}: {
  readonly scroll: BotChatTimelineScroll;
  readonly conversation: BotConversationActions;
  readonly view: BotChatTimelineView;
  readonly actions: BotChatTimelineActions;
  readonly active: boolean;
  /** Where the Bot runs, for the terminals that it looks after. */
  readonly place: Pick<BotLendCardsProps, "service" | "computer" | "live">;
}) {
  const colors = useThemeColors();
  const { list, timeline, scrollProps, localTaskCards } = scroll;
  const { items, notice, freshNotice, bot, now, cardsById, startersDisabled, connectorCards } =
    view;
  const {
    onSelectStarter,
    onOpenBotSettings,
    onOpenOutside,
    onNotice,
    onOpenTerminal,
    onOpenPreview,
    onShowLocalTask,
  } = actions;

  const linked = decisionTarget(
    conversation.readOnlySource === "snapshot" && place.live ? undefined : view.decision,
    conversation.state.items,
    cardsById,
    conversation.localTasks,
    !place.live,
  );
  const linkedItem = linked?.itemId;
  useLinkedDecisionScroll(items, active, linkedItem, timeline);

  async function answerCard(card: BotDecisionCardView, answer: BotDecisionAnswer) {
    onNotice(null);
    try {
      const res = await conversation.answerCard(card.id, card.version, answer);
      if (res.ok) return true;
      onNotice(
        res.reason === "expired"
          ? "This request has expired."
          : res.reason === "invalid_answer"
            ? (res.detail ?? "Could not submit decision. Please try again.")
            : "Already handled on another device.",
      );
    } catch {
      onNotice(DECISION_NOT_SENT);
    }
    return false;
  }

  async function replyCard(cardId: string, text: string) {
    onNotice(null);
    try {
      await conversation.replyCard(cardId, text);
      return true;
    } catch {
      onNotice(REPLY_NOT_SENT);
      return false;
    }
  }

  return (
    <View className="flex-1">
      <FlashList
        ref={list}
        onLoad={timeline.onLoad}
        data={items}
        keyExtractor={(item) => item.id}
        getItemType={(item) => item.kind}
        maintainVisibleContentPosition={timeline.maintainVisibleContentPosition}
        {...scrollProps}
        onScroll={(event) => {
          scrollProps.onScroll(event);
          timeline.onScroll(event);
        }}
        onScrollBeginDrag={timeline.onUserScrollBegin}
        onScrollEndDrag={timeline.onUserScrollEnd}
        onMomentumScrollBegin={timeline.onUserScrollBegin}
        onMomentumScrollEnd={timeline.onUserScrollEnd}
        onContentSizeChange={timeline.onContentSizeChange}
        keyboardShouldPersistTaps="handled"
        contentContainerClassName="px-4 pb-6 pt-2"
        testID="bot-chat-timeline"
        ItemSeparatorComponent={BotTimelineGap}
        ListHeaderComponent={
          <View className="gap-3">
            {conversation.hasEarlierMessages && conversation.loadEarlierMessages && (
              <View className="items-center pb-1">
                <Button
                  size="small"
                  variant="secondary"
                  testID="bot-load-earlier"
                  disabled={Boolean(conversation.loadingEarlier)}
                  onPress={() => {
                    void conversation.loadEarlierMessages?.().catch(() => {
                      onNotice(
                        "Could not read earlier messages. Try again when the Computer is online.",
                      );
                    });
                  }}
                >
                  {conversation.loadingEarlier
                    ? "Loading earlier messages…"
                    : "Load earlier messages"}
                </Button>
              </View>
            )}
          </View>
        }
        ListFooterComponent={
          bot ? (
            <>
              <BotLendCards
                {...place}
                bot={bot}
                now={now}
                onNotice={onNotice}
                onOpenTerminal={onOpenTerminal}
              />
              <BotLocalTaskCards
                ref={localTaskCards}
                botName={bot.name}
                tasks={conversation.localTasks}
                linkedTask={linked?.taskKey}
                onOpenTerminal={({ coreId, terminalId }, title) =>
                  onOpenTerminal({ environmentId: bot.environmentId, coreId, terminalId }, title)
                }
                onOpenPreview={onOpenPreview}
                onOpenOutside={onOpenOutside}
                onShowCard={onShowLocalTask}
              />
            </>
          ) : null
        }
        renderItem={({ item }) => {
          if (item.kind === "starters") {
            return (
              <View className="gap-3">
                <View
                  testID="bot-first-message-starters"
                  accessibilityLabel="Starters"
                  className="items-start gap-2"
                >
                  {BOT_CONVERSATION_STARTERS.map((starter, index) => (
                    <Pressable
                      key={starter}
                      testID={`bot-starter-${index}`}
                      accessibilityRole="button"
                      accessibilityState={{ disabled: startersDisabled }}
                      disabled={startersDisabled}
                      onPress={() => onSelectStarter(starter)}
                      style={[
                        styles.starterPill,
                        {
                          backgroundColor: colors.fillRegular,
                          opacity: startersDisabled ? 0.5 : 1,
                        },
                      ]}
                    >
                      <Text className="text-body text-fg">{starter}</Text>
                    </Pressable>
                  ))}
                </View>

                <View
                  testID="bot-first-message-guardrails"
                  className="flex-row items-center gap-1.5"
                >
                  <Icon accessible={false} name="shield-outline" size={13} color={colors.fgMuted} />
                  <Text className="flex-1 text-label text-fg-muted">
                    {DEFAULT_GUARDRAILS_SUMMARY}
                  </Text>
                  <Pressable
                    testID="bot-guardrails-view-button"
                    accessibilityRole="button"
                    onPress={onOpenBotSettings}
                    hitSlop={8}
                  >
                    <Text className="text-label font-medium text-accent underline">View</Text>
                  </Pressable>
                </View>
              </View>
            );
          }
          if (item.kind === "live_reply") {
            return (
              <View key={item.turnId} className="gap-3">
                <BotLiveActivity
                  turnId={item.turnId}
                  conversation={conversation.liveConversation}
                />
                <BotLiveReply
                  turnId={item.turnId}
                  conversation={conversation.liveConversation}
                  active={active}
                />
              </View>
            );
          }
          if (item.kind === "user_message") {
            return <BotOwnerMessage item={item} />;
          }
          if (item.kind === "assistant_message") {
            return (
              <View testID={`bot-msg-assistant-${item.seq}`} className="gap-1">
                {item.parts.map(
                  (part) =>
                    part.kind === "text" &&
                    part.text && <BotMarkdown key={part.id} text={part.text} />,
                )}
              </View>
            );
          }
          if (item.kind === "activity_summary") {
            return (
              <ActivitySummaryBlock
                key={item.id}
                id={item.id}
                label={formatWorkedDuration(item.durationMs)}
                entries={item.entries}
              />
            );
          }
          if (item.kind === "decision_card") {
            const card = cardsById.get(item.cardId);
            if (!card) return null;
            const timeLabel = formatBotRelativeTime(card.createdAt, now);
            if (card.kind === "connector" && card.status === "pending")
              return connectorCards.render(card, {
                timeLabel,
                answering: conversation.answeringCardId === card.id,
                onNotNow: () => void answerCard(card, { decision: "not_now" }),
              });
            return (
              <View
                className={linkedItem === item.id ? "rounded-panel border-2 border-accent" : ""}
              >
                <BotDecisionCard
                  key={card.id}
                  card={card}
                  currentDeviceLabel={mobileDeviceLabel().name}
                  timeLabel={timeLabel}
                  pending={conversation.answeringCardId === card.id}
                  onAnswer={(answer) => answerCard(card, answer)}
                  onReply={(text) => replyCard(card.id, text)}
                  {...(bot && { botName: bot.name })}
                  onOpenModelSettings={onOpenBotSettings}
                  onOpenBotSettings={onOpenBotSettings}
                  onOpenOutside={onOpenOutside}
                />
              </View>
            );
          }
          if (item.code === "stopped") {
            return (
              <Text testID="bot-turn-stopped" className="text-caption text-fg-subtle">
                {item.text}
              </Text>
            );
          }
          return (
            <View
              accessibilityLabel={item.code === "created" ? "New" : "Notice"}
              className="flex-row items-center gap-2.5"
            >
              <View style={[styles.separatorLine, { backgroundColor: colors.lineHair }]} />
              <Text className="text-center text-caption text-fg-subtle">{item.text}</Text>
              <View style={[styles.separatorLine, { backgroundColor: colors.lineHair }]} />
            </View>
          );
        }}
      />
      {/* Outside the list, so a failed send or answer is on screen wherever the chat is scrolled. */}
      {linked?.notice && (
        <Text accessibilityLiveRegion="polite" className="px-4 pt-1.5 text-body text-fg-muted">
          {linked.notice}
        </Text>
      )}
      {notice !== null && (
        <View className="px-3 pt-1.5">
          <Callout tone="warning" alert testID="bot-chat-notice">
            {notice}
          </Callout>
        </View>
      )}
      {freshNotice !== null && (
        <Text testID="bot-chat-fresh-notice" className="px-4 pt-1.5 text-label text-fg-muted">
          {freshNotice}
        </Text>
      )}
      {!timeline.atLatest && (
        <View className="items-center">
          <Button
            size="small"
            variant="secondary"
            testID="bot-jump-to-latest"
            onPress={timeline.jumpToLatest}
          >
            Jump to latest
          </Button>
        </View>
      )}
    </View>
  );
}

/** Builds the timeline items with the starters or live-reply sentinels appended per conversation state. */
export function botTimelineItems(
  items: readonly BotConversationItem[],
  isFirstMessage: boolean,
  liveTurnId: string | undefined,
): readonly BotTimelineItem[] {
  return isFirstMessage
    ? [...items, STARTER_ITEM]
    : liveTurnId &&
        !items.some((item) => item.kind === "assistant_message" && item.turnId === liveTurnId)
      ? [...items, { kind: "live_reply", id: `live:${liveTurnId}`, turnId: liveTurnId }]
      : items;
}

export function BotOwnerMessage({
  item,
}: {
  readonly item: Extract<BotConversationItem, { kind: "user_message" }>;
}) {
  return (
    <View className="max-w-[82%] gap-1 self-end">
      <View testID={`bot-msg-user-${item.seq}`} className="rounded-[20px] bg-accent px-3.5 py-2.5">
        <Text className="text-body text-fg-on-accent">{item.text}</Text>
      </View>
      {item.source.kind === "chat_account" && (
        <Text className="self-end pr-4 text-label text-fg-muted">
          via {"\u2068"}
          {item.source.label}
          {"\u2069"}
        </Text>
      )}
    </View>
  );
}

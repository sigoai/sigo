// The text of a Bot's chat (IOSBotChat board, decision 0225): messages, settled cards, the Tasks it gave out and their
// results. What it asks stands in the card below.
import {
  botTurnWaitLine,
  formatBotRelativeTime,
  formatWorkedDuration,
  lastPictureMessage,
  memoryWithout,
  toldActivity,
  waitingMessageId,
  type BotConversationItem,
  type BotDecisionCardView,
  type MemoryReceipt,
} from "@sigo/bots/contract";
import { type ReactElement, type ReactNode, type RefObject } from "react";
import { FlatList, Pressable, Text, View } from "react-native";

import { mobileDeviceLabel } from "../environment/device-label.ts";
import { InvertedListFrame } from "../page-header/inverted-list-frame.tsx";
import { useThemeColors } from "../platform/theme/useThemeColors.ts";
import { BotDecisionCard, Button, Icon, useColumnWidth } from "../ui/index.ts";
import { useChatLook } from "../ui/patterns/chat-thread/useChatLook.ts";
import {
  BotAttachments,
  BotAttachmentsProvider,
  BotSkippedAttachments,
} from "./bot-attachments.tsx";
import { BotLiveActivity, ActivitySummaryBlock } from "./bot-chat-activity.tsx";
import { botChatStyles as styles } from "./bot-chat-styles.ts";
import { BotLiveReply } from "./bot-live-reply.tsx";
import { BotProposalLine } from "./bot-proposal-card.tsx";
import { RememberedLine } from "./bot-remembered-line.tsx";
import { BotReplyBubble } from "./bot-reply-bubble.tsx";
import type { RoutineSelection } from "./bot-routine-conversation.tsx";
import { routineTime } from "./bot-routine-list.tsx";
import { BotSeen } from "./bot-seen.tsx";
import { BotSight } from "./bot-sight.tsx";
import type { BotConversationActions } from "./use-bot-conversation.ts";
import type { useBotTimelineScroll } from "./use-bot-timeline-scroll.ts";

export type BotTimelineItem =
  | {
      readonly kind: "report";
      readonly id: string;
      readonly selection: RoutineSelection;
      readonly createdAt: number;
      readonly preview: string;
    }
  | BotConversationItem
  | { readonly kind: "live_reply"; readonly id: string; readonly turnId: string };

/** A settled card has nothing left to answer. */
const NO_ANSWER = () => undefined;

export function BotTimelineGap() {
  return <View className="h-[20px]" />;
}

export function BotChatTimeline({
  scroll: { list, timeline, barInset = 0 },
  conversation,
  computerName,
  items,
  cardsById,
  now,
  active,
  taskCards,
  onProblem,
  onOpenOutside,
  onOpenTask,
  onOpenBot,
  onOpenRoutine,
  onOpenMemory,
  onForget,
  onChangeModel,
}: {
  readonly scroll: {
    readonly list: RefObject<FlatList<BotTimelineItem> | null>;
    readonly timeline: ReturnType<typeof useBotTimelineScroll<BotTimelineItem>>;
    /** Height of the translucent iOS bar content scrolls behind; 0 when laid out below the bar. */
    readonly barInset?: number;
  };
  readonly conversation: BotConversationActions;
  readonly computerName: string;
  readonly items: readonly BotTimelineItem[];
  readonly cardsById: ReadonlyMap<string, BotDecisionCardView>;
  readonly now: number;
  readonly active: boolean;
  /** The Local Tasks and their results, below what was said. */
  readonly taskCards: ReactNode;
  readonly onProblem: (text: string) => void;
  readonly onOpenRoutine: (selection: RoutineSelection) => void;
  readonly onOpenBot: ((id: string) => void) | undefined;
  readonly onOpenOutside: (id: string) => void;
  /** Opens the page of a Task. */
  readonly onOpenTask: (taskId: string) => void;
  readonly onOpenMemory: () => void;
  /** Takes a line that the Bot wrote out of Memory again. Undefined while its computer is away. */
  readonly onForget: ((receipt: MemoryReceipt) => void) | undefined;
  readonly onChangeModel: () => void;
}) {
  const colors = useThemeColors();
  const side = 20 + Math.max(0, (useColumnWidth() - 680) / 2);
  const { hasEarlierMessages, loadEarlierMessages, loadingEarlier, state } = conversation;
  const botName = state.bot?.name ?? "The Bot";
  const withPicture = lastPictureMessage(state.items);
  const live = conversation.readOnlySource !== "snapshot";
  const { waits } = conversation;
  // The turns of later messages, and what the Bot said, are items after it.
  const newest = state.items.at(-1);
  const waitsUnder = waitingMessageId(state.items, state.activeTurn, waits);

  function renderTimelineItem(item: BotTimelineItem): ReactElement | null {
    if (item.kind === "report")
      return (
        <Pressable
          accessibilityRole="button"
          onPress={() => onOpenRoutine(item.selection)}
          className="min-h-12 justify-center"
        >
          <Text numberOfLines={1} className="text-label text-fg-muted">
            {routineTime(item.createdAt, now)}
            {"  "}
            <Text className="font-semibold">{item.selection.name}</Text>
            {"  "}
            {item.preview}
          </Text>
        </Pressable>
      );
    if (item.kind === "live_reply") {
      const liveTurn = { turnId: item.turnId, conversation: conversation.liveConversation };
      return (
        <View className="gap-3">
          <BotLiveActivity {...liveTurn} />
          <BotLiveReply {...liveTurn} active={active} />
        </View>
      );
    }
    if (item.kind === "user_message")
      return (
        <View className="gap-[6px]">
          <BotOwnerMessage
            item={item}
            botName={botName}
            sight={
              item.id === withPicture && (
                <BotSight
                  place="message"
                  target={conversation.target}
                  botId={item.botId}
                  botName={botName}
                  live={live}
                  onChangeModel={onChangeModel}
                />
              )
            }
          />
          {item === newest && (
            <BotSeen conversation={conversation.liveConversation} turnId={item.turnId} />
          )}
          {waits && item.id === waitsUnder && (
            // Nothing can be done about it and it ends by itself, so it is plain text (decision 0238).
            <Text
              testID="bot-turn-waits"
              accessibilityLiveRegion="polite"
              className="mt-[8px] px-[16px] text-body text-fg-muted"
            >
              {botTurnWaitLine(botName, waits)}
            </Text>
          )}
        </View>
      );
    if (item.kind === "assistant_message")
      return (
        <View testID={`bot-msg-assistant-${item.seq}`} className="gap-1.5">
          <BotAttachments
            attachments={item.attachments}
            botId={item.botId}
            conversationId={item.conversationId}
            side="start"
          />
          <View className="gap-[8px]">
            {item.parts.map(
              (part) =>
                part.kind === "text" &&
                part.text && <BotReplyBubble key={part.id} text={part.text} />,
            )}
          </View>
          <BotSkippedAttachments skipped={item.skippedAttachments} botName={botName} side="start" />
        </View>
      );
    if (item.kind === "task_result")
      return (
        <View testID={`bot-task-result-${item.seq}`} className="items-start gap-1">
          <BotReplyBubble text={item.text} />
          <Pressable
            accessibilityRole="button"
            accessibilityLabel={`Open the Task: ${item.title}`}
            onPress={() => onOpenTask(item.taskId)}
            className="min-h-12 max-w-full flex-row items-center gap-1 px-[16px]"
          >
            <Text numberOfLines={1} className="shrink text-label text-fg-muted">
              {item.title}
            </Text>
            <Icon accessible={false} name="chevron-forward" size={12} color={colors.fgMuted} />
          </Pressable>
        </View>
      );
    if (item.kind === "activity_summary") {
      const { steps, remembered } = toldActivity(item.entries);
      return (
        <View>
          {steps.length > 0 && (
            <ActivitySummaryBlock
              id={item.id}
              label={formatWorkedDuration(item.durationMs)}
              entries={steps}
            />
          )}
          {remembered.map((receipt) => (
            <RememberedLine
              key={receipt.id}
              receipt={receipt}
              onOpen={onOpenMemory}
              onForget={
                onForget && memoryWithout(state.documents, receipt) !== undefined
                  ? () => onForget(receipt)
                  : undefined
              }
            />
          ))}
        </View>
      );
    }
    if (item.kind === "decision_card") {
      const card = cardsById.get(item.cardId);
      if (card?.kind === "new_bot")
        return (
          <BotProposalLine card={card} device={mobileDeviceLabel().name} onOpenBot={onOpenBot} />
        );
      return card ? (
        <BotDecisionCard
          card={card}
          currentDeviceLabel={mobileDeviceLabel().name}
          when={formatBotRelativeTime(card.settledAt ?? card.createdAt, now)}
          botName={botName}
          onAnswer={NO_ANSWER}
          onOpenOutside={onOpenOutside}
        />
      ) : null;
    }
    if (item.code === "stopped")
      return (
        <Text testID="bot-turn-stopped" className="px-[16px] text-body text-fg-muted">
          {item.text}
        </Text>
      );
    return (
      <View
        accessibilityLabel={item.code === "created" ? "New" : "Notice"}
        className="flex-row items-center gap-2.5"
      >
        <View style={[styles.separatorLine, { backgroundColor: colors.lineHair }]} />
        <Text className="text-center text-label text-fg-muted">{item.text}</Text>
        <View style={[styles.separatorLine, { backgroundColor: colors.lineHair }]} />
      </View>
    );
  }

  return (
    <BotAttachmentsProvider
      target={conversation.target}
      live={live}
      botName={botName}
      computerName={computerName}
      items={state.items}
    >
      <InvertedListFrame>
        <FlatList
          ref={list}
          // Inverted FlatList anchors index 0 at the visual bottom, so scrolling up into older history moves forward
          // without measuring unrendered items above the viewport.
          data={items.toReversed()}
          inverted
          keyExtractor={(item) => item.id}
          maintainVisibleContentPosition={timeline.maintainVisibleContentPosition}
          contentInsetAdjustmentBehavior="never"
          scrollEventThrottle={16}
          scrollIndicatorInsets={{ bottom: barInset }}
          removeClippedSubviews={false}
          initialNumToRender={12}
          maxToRenderPerBatch={6}
          windowSize={9}
          onScroll={timeline.onScroll}
          onScrollBeginDrag={timeline.onUserScrollBegin}
          onScrollEndDrag={timeline.onUserScrollEnd}
          onMomentumScrollBegin={timeline.onUserMomentumBegin}
          onMomentumScrollEnd={timeline.onUserScrollEnd}
          onLayout={timeline.onLayout}
          keyboardShouldPersistTaps="handled"
          ItemSeparatorComponent={BotTimelineGap}
          contentContainerStyle={{
            flexGrow: 1,
            paddingTop: 24,
            paddingBottom: 8 + barInset,
            paddingHorizontal: side,
          }}
          testID="bot-chat-timeline"
          {...(taskCards !== null &&
            taskCards !== undefined && { ListHeaderComponent: <>{taskCards}</> })}
          {...(hasEarlierMessages &&
            loadEarlierMessages && {
              ListFooterComponent: (
                <View className="items-center pb-4">
                  <Button
                    size="small"
                    variant="secondary"
                    testID="bot-load-earlier"
                    disabled={Boolean(loadingEarlier)}
                    onPress={() => {
                      void loadEarlierMessages().catch(() =>
                        onProblem(
                          "Earlier messages did not load. Try again when the computer is back.",
                        ),
                      );
                    }}
                  >
                    {loadingEarlier ? "Loading earlier messages\u2026" : "Load earlier messages"}
                  </Button>
                </View>
              ),
            })}
          renderItem={({ item }) => renderTimelineItem(item)}
        />
      </InvertedListFrame>
    </BotAttachmentsProvider>
  );
}

/** What the owner wrote, and the chat app if that is where: a message somebody else sent from it is noticed (0219). */
export function BotOwnerMessage({
  item: { seq, source, text, botId, conversationId, attachments, skippedAttachments },
  botName,
  sight,
}: {
  readonly item: Extract<BotConversationItem, { kind: "user_message" }>;
  readonly botName: string;
  /** That the model cannot see its images, below everything else. */
  readonly sight?: ReactNode;
}) {
  const { reading } = useChatLook();
  const chatApp = source.kind === "chat_account" ? source.label : undefined;
  return (
    <View className="items-end gap-1.5">
      <BotAttachments
        attachments={attachments}
        botId={botId}
        conversationId={conversationId}
        side="end"
      />
      {text !== "" && (
        <View
          testID={`bot-msg-user-${seq}`}
          className="max-w-[80%] rounded-[22px] bg-fill-primary px-[16px] py-[10px]"
        >
          <Text selectable className={`text-fg-on-primary ${reading}`}>
            {text}
          </Text>
        </View>
      )}
      {chatApp !== undefined && (
        <Text className="mx-4 max-w-[82%] text-label text-fg-muted">
          {`via \u2068${chatApp}\u2069`}
        </Text>
      )}
      <BotSkippedAttachments
        skipped={skippedAttachments}
        botName={botName}
        chatApp={chatApp}
        side="end"
      />
      {sight}
    </View>
  );
}

/** The rows of the conversation, with the answer that is being written after the last. */
export function botTimelineItems(
  items: readonly BotConversationItem[],
  cardsById: ReadonlyMap<string, BotDecisionCardView>,
  liveTurnId: string | undefined,
  reports: readonly RoutineSelection[] = [],
): readonly BotTimelineItem[] {
  const visible = items.filter((item) => {
    if (item.kind === "activity_summary") {
      const { steps, remembered } = toldActivity(item.entries);
      return steps.length + remembered.length > 0;
    }
    if (item.kind !== "decision_card") return true;
    const card = cardsById.get(item.cardId);
    // What waits stands in the card at the bottom; in the text it only leaves its line.
    return card !== undefined && (card.status !== "pending" || card.kind === "delivery");
  });
  const shown = [
    ...visible,
    ...reports.flatMap((selection) =>
      selection.hit.state.kind === "reported"
        ? [
            {
              kind: "report" as const,
              id: "report:" + selection.hit.id,
              selection,
              preview: selection.hit.state.report.trim().split(/\r?\n/, 1)[0] ?? "",
              createdAt: selection.hit.createdAt,
            },
          ]
        : [],
    ),
  ].sort((a, b) => a.createdAt - b.createdAt);
  return liveTurnId &&
    !shown.some((item) => item.kind === "assistant_message" && item.turnId === liveTurnId)
    ? [...shown, { kind: "live_reply", id: `live:${liveTurnId}`, turnId: liveTurnId }]
    : shown;
}

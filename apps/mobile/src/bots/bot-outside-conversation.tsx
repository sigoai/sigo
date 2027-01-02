import type { BotConversationStore } from "@sigo/bots/client";
import {
  formatBotRelativeTime,
  outsideMessages,
  type BotConversationTranscript,
  type BotSummary,
  type OutsideConversation,
} from "@sigo/bots/contract";
import {
  useOutsideConversation,
  useOutsideList,
  type BotActionTarget,
  type OutsideWindow,
} from "@sigo/bots/headless";
import { FlatList, Text, View } from "react-native";

import { InvertedListFrame } from "../page-header/inverted-list-frame.tsx";
import { usePageHeader } from "../page-header/page-header-slot.tsx";
import { backItem } from "../page-header/page-header.ts";
import { PageStack } from "../page-header/page-stack.tsx";
import { ScreenModal } from "../page-header/screen-modal.tsx";
import { BotAvatar, Button, Skeleton, SkeletonList, WorkingText, useSheet } from "../ui/index.ts";
import {
  BotAttachments,
  BotAttachmentsProvider,
  BotSkippedAttachments,
} from "./bot-attachments.tsx";
import { BotFreshStartSheet } from "./bot-fresh-start-sheet.tsx";

const BONES = ["w-[92%]", "w-[78%]", "w-[64%]"] as const;
/** At the end of the inverted list a new message keeps the end in view; scrolled up, nothing moves. */
const TIMELINE_MVCP = { minIndexForVisible: 0, autoscrollToTopThreshold: 10 };

function OutsideMessageGap() {
  return <View className="h-[22px]" />;
}

interface OutsidePageProps {
  readonly bot: BotSummary;
  readonly target: BotActionTarget;
  /** The conversation state of the Bot's page. The conversation that opens shows through it. */
  readonly conversation: BotConversationStore;
  readonly conversations: readonly OutsideConversation[];
  readonly saved: readonly OutsideWindow[] | undefined;
  readonly id: string;
  readonly offline: boolean;
  readonly computerName: string;
  readonly now: number;
  readonly onBack: () => void;
}

export function BotOutsidePage(props: OutsidePageProps) {
  const { bot, target, offline, id, onBack } = props;
  const conversations = useOutsideList(target, bot.id, props.conversations, offline);
  const outside = conversations.find((row) => row.id === id);
  if (!outside) return null;
  return (
    <ScreenModal screenId="bot-outside" presentation="fullScreenModal" onDismiss={onBack}>
      <PageStack
        header={{
          title: outside.title,
          titleView: (
            <View className="min-w-0 items-center">
              <Text numberOfLines={1} className="text-body font-semibold text-fg">
                {outside.title}
              </Text>
              <Text numberOfLines={1} className="text-label text-fg-muted">
                {outside.sourceLabel}
              </Text>
            </View>
          ),
          left: [backItem({ title: "Back", onPress: onBack })],
        }}
      >
        <LiveOutside {...props} outside={outside} />
      </PageStack>
    </ScreenModal>
  );
}

function LiveOutside({
  bot,
  target,
  conversation,
  offline,
  computerName,
  now,
  saved,
  outside,
}: OutsidePageProps & { readonly outside: OutsideConversation }) {
  const view = useOutsideConversation(
    target,
    bot.id,
    conversation,
    outside,
    offline,
    saved?.find(({ id }) => id === outside.id),
  );
  const fresh = useSheet();
  const { transcript, loading, retry, freshStart } = view;
  if (loading)
    return (
      <SkeletonList
        count={BONES.length}
        accessibilityLabel="Loading the conversation"
        className="gap-5 p-4"
        renderItem={({ index }) => (
          <View className="flex-row gap-[10px]">
            <Skeleton className="size-[24px] rounded-full" />
            <View className="flex-1 gap-[10px] pt-[5px]">
              <Skeleton className="h-[12px] w-[26%] rounded-full" />
              <Skeleton className={`h-[12px] rounded-full ${BONES[index]}`} />
            </View>
          </View>
        )}
      />
    );
  if (!transcript)
    return (
      <View className="flex-1 justify-end gap-3 bg-surface-canvas p-5">
        <Text className="text-title-lg font-bold text-fg">This conversation did not load</Text>
        {!offline && (
          <Button variant="primary" onPress={retry}>
            Try again
          </Button>
        )}
      </View>
    );
  return (
    <BotAttachmentsProvider
      target={target}
      live={!offline}
      botName={bot.name}
      computerName={computerName}
      items={transcript.items}
    >
      <BotOutsideConversation
        bot={bot}
        outside={outside}
        transcript={transcript}
        offline={offline}
        now={now}
        onStop={view.stop}
        stopping={view.stopping}
        notStopped={view.notStopped}
        onFresh={() => {
          freshStart.reset();
          void fresh.present();
        }}
      />
      <BotFreshStartSheet
        controller={fresh}
        place="outside"
        botName={bot.name}
        freshStart={freshStart}
        onDone={fresh.cancel}
      />
    </BotAttachmentsProvider>
  );
}

export function BotOutsideConversation({
  bot,
  outside,
  transcript,
  offline,
  now,
  onStop,
  stopping,
  notStopped,
  onFresh,
  animateActivity = true,
}: {
  readonly bot: Pick<BotSummary, "id" | "name" | "avatar">;
  readonly outside: OutsideConversation;
  readonly transcript: BotConversationTranscript;
  readonly offline: boolean;
  readonly now: number;
  readonly onStop: () => void;
  readonly stopping: boolean;
  readonly notStopped: boolean;
  readonly onFresh: () => void;
  readonly animateActivity?: boolean;
}) {
  const { barInset } = usePageHeader(undefined);
  const last = transcript.items.at(-1);
  const justReset = last?.kind === "system_notice" && last.code === "context_reset";
  const messages = outsideMessages(transcript, bot.name).toReversed();
  return (
    <View className="flex-1 bg-surface-canvas" testID="bot-outside-conversation">
      <InvertedListFrame>
        <FlatList
          data={messages}
          inverted
          keyExtractor={(item) => item.id}
          maintainVisibleContentPosition={TIMELINE_MVCP}
          contentInsetAdjustmentBehavior="never"
          scrollIndicatorInsets={{ bottom: barInset }}
          removeClippedSubviews={false}
          initialNumToRender={15}
          maxToRenderPerBatch={6}
          windowSize={9}
          keyboardShouldPersistTaps="handled"
          ItemSeparatorComponent={OutsideMessageGap}
          contentContainerStyle={{
            flexGrow: 1,
            paddingHorizontal: 16,
            paddingTop: 16,
            paddingBottom: 16 + barInset,
          }}
          renderItem={({ item }) =>
            item.kind === "notice" ? (
              <Text className="text-center text-label text-fg-subtle">{item.text}</Text>
            ) : (
              <View className="flex-row items-start gap-2.5">
                {item.bot ? (
                  <View className="size-6 items-center justify-center">
                    <BotAvatar {...bot.avatar} size="sm" />
                  </View>
                ) : (
                  <View className="size-6 items-center justify-center rounded-full bg-fill-regular">
                    <Text className="text-label font-semibold text-fg-muted">
                      {Array.from(item.speaker)[0]?.toUpperCase()}
                    </Text>
                  </View>
                )}
                <View className="min-w-0 flex-1 gap-0.5">
                  <View className="flex-row items-baseline gap-2">
                    <Text className="min-h-6 shrink text-body font-semibold text-fg">
                      {item.speaker}
                    </Text>
                    {!item.working && (
                      <Text className="text-label text-fg-muted">
                        {formatBotRelativeTime(item.createdAt, now)}
                      </Text>
                    )}
                  </View>
                  {item.activity.map((line) => (
                    <Text key={line} className="text-body text-fg-muted">
                      {line}
                    </Text>
                  ))}
                  {item.attachments.length > 0 && (
                    <View className="my-1.5">
                      <BotAttachments
                        attachments={item.attachments}
                        botId={bot.id}
                        conversationId={outside.id}
                        side="start"
                      />
                    </View>
                  )}
                  {item.text !== "" && <Text className="text-title text-fg">{item.text}</Text>}
                  <BotSkippedAttachments
                    skipped={item.skippedAttachments}
                    botName={bot.name}
                    side="start"
                  />
                  {item.working && (
                    <View className="flex-row items-center gap-1">
                      {animateActivity ? (
                        <WorkingText>{item.working}</WorkingText>
                      ) : (
                        <Text className="shrink text-body text-fg-muted">{item.working}</Text>
                      )}
                      <Text className="text-body text-fg-muted">
                        {Math.max(0, Math.floor((now - item.createdAt) / 1000))}s
                      </Text>
                    </View>
                  )}
                </View>
              </View>
            )
          }
        />
      </InvertedListFrame>
      <View className="mx-4 mb-8 gap-3.5 rounded-[26px] bg-surface-card px-[18px] py-4">
        {offline ? (
          <>
            <Text className="text-callout font-semibold text-fg">Computer offline</Text>
            <Text className="text-body text-fg-muted">
              These are the last messages on this device. Newer ones show when the computer is back.
            </Text>
          </>
        ) : outside.ended ? (
          <>
            <Text className="text-callout font-semibold text-fg">This conversation has ended</Text>
            <Text className="text-body text-fg-muted">
              {bot.name} no longer answers here. You can still read it.
            </Text>
          </>
        ) : (
          <>
            {notStopped ? (
              <Text className="text-body text-fg-muted">
                {bot.name} was not stopped. Check the connection and try again.
              </Text>
            ) : (
              <Text className="text-body text-fg-muted">
                To say something, write in {"\u2068"}
                {outside.sourceLabel}
                {"\u2069"}.
              </Text>
            )}
            {transcript.activeTurn ? (
              <Button
                full
                variant="secondary"
                loading={stopping}
                onPress={onStop}
                accessibilityLabel={`Stop ${bot.name}`}
              >
                Stop
              </Button>
            ) : (
              !justReset && (
                <Button
                  full
                  variant="secondary"
                  onPress={onFresh}
                  accessibilityLabel="Start fresh in this conversation"
                >
                  Start fresh…
                </Button>
              )
            )}
          </>
        )}
      </View>
    </View>
  );
}

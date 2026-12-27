import {
  formatBotRelativeTime,
  outsideMessages,
  type BotSummary,
  type OutsideConversation,
  type OutsideTranscript,
} from "@sigo/bots/contract";
import {
  useOutsideConversation,
  useOutsideList,
  type BotActionTarget,
  type OutsideWindow,
} from "@sigo/bots/headless";
import { useState } from "react";
import { Text, Pressable, View } from "react-native";

import { backItem } from "../page-header/page-header.ts";
import { PageStack } from "../page-header/page-stack.tsx";
import { ScreenModal } from "../page-header/screen-modal.tsx";
import {
  BotAvatar,
  Button,
  Sheet,
  SheetHeader,
  SheetScrollView,
  StatusDot,
  WorkingText,
  useSheet,
  type SheetController,
} from "../ui/index.ts";
import { FlashList } from "../ui/infra/flash-list/FlashList.ts";
import { BotFreshStartSheet } from "./bot-fresh-start-sheet.tsx";
import type { BotConversationActions } from "./use-bot-conversation.ts";

export function useOutsidePage(
  conv: BotConversationActions,
  bot: BotSummary | undefined,
  now: number,
  initialOutside?: string,
) {
  const sheet = useSheet<string>();
  const [outsideId, setOutsideId] = useState(initialOutside);
  if (!bot) return { header: {}, page: null, open: setOutsideId };
  const offline = conv.readOnlySource === "snapshot";
  const conversations = conv.state.outsideConversations;
  function openList() {
    void sheet.present().then((outcome) => {
      if (outcome.status === "confirmed") setOutsideId(outcome.value);
    });
  }
  return {
    open: setOutsideId,
    header: {
      right: [
        {
          kind: "menu" as const,
          icon: "ellipsis-horizontal" as const,
          accessibilityLabel: "More",
          actions: [
            {
              title: "Outside conversations",
              icon: "chatbubbles-outline" as const,
              onPress: openList,
            },
          ],
        },
      ],
    },
    page: (
      <>
        <BotOutsideSheet
          controller={sheet}
          botName={bot.name}
          conversations={conversations}
          offline={offline}
          now={now}
        />
        {outsideId && conv.outsideTarget && (
          <BotOutsidePage
            key={outsideId}
            bot={bot}
            target={conv.outsideTarget}
            conversations={conversations}
            saved={conv.savedOutside}
            id={outsideId}
            offline={offline}
            now={now}
            onBack={() => setOutsideId(undefined)}
          />
        )}
      </>
    ),
  };
}

interface OutsideListProps {
  readonly botName: string;
  readonly conversations: readonly OutsideConversation[];
  readonly offline: boolean;
  readonly now: number;
}

export function BotOutsideSheet({
  controller,
  ...props
}: OutsideListProps & { readonly controller: SheetController<string> }) {
  return (
    <Sheet controller={controller} size="two-detent">
      <SheetHeader title="Outside conversations" />
      <SheetScrollView>
        <BotOutsideList {...props} onOpen={controller.confirm} />
      </SheetScrollView>
    </Sheet>
  );
}

export function BotOutsideList({
  botName,
  conversations,
  offline,
  now,
  onOpen,
}: OutsideListProps & { readonly onOpen: (id: string) => void }) {
  const rows = [...conversations].sort((a, b) => b.lastActivityAt - a.lastActivityAt);
  return (
    <View testID="bot-outside-list" className="gap-3 px-4 pb-6">
      {offline && (
        <Text className="text-callout text-fg-muted">
          Computer offline. These are the conversations this phone has.
        </Text>
      )}
      {!rows.length && (
        <Text className="text-callout text-fg-muted">
          What people ask {botName} in a chat app shows up here.
        </Text>
      )}
      <View className="overflow-hidden rounded-card bg-surface-card">
        {rows.map(({ id, title, sourceLabel, ended, lastActivityAt, working }, index) => (
          <Pressable
            key={id}
            accessibilityRole="button"
            onPress={() => onOpen(id)}
            className={`flex-row items-center gap-3 px-4 py-3 ${index > 0 ? "border-t border-line-hair" : ""}`}
          >
            <View className="min-w-0 flex-1">
              <Text
                className={offline ? "text-body text-fg-muted" : "text-body text-fg"}
                numberOfLines={1}
              >
                {title}
              </Text>
              <Text className="text-label text-fg-muted" numberOfLines={1}>
                {ended && "Ended · "}
                {sourceLabel}
              </Text>
            </View>
            {working && !offline && !ended ? (
              <View accessibilityLabel="Working">
                <StatusDot status="active" />
              </View>
            ) : (
              <Text className="text-callout text-fg-muted">
                {formatBotRelativeTime(lastActivityAt, now)}
              </Text>
            )}
          </Pressable>
        ))}
      </View>
    </View>
  );
}

interface OutsidePageProps {
  readonly bot: BotSummary;
  readonly target: BotActionTarget;
  readonly conversations: readonly OutsideConversation[];
  readonly saved: readonly OutsideWindow[] | undefined;
  readonly id: string;
  readonly offline: boolean;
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
  offline,
  now,
  saved,
  outside,
}: OutsidePageProps & { readonly outside: OutsideConversation }) {
  const view = useOutsideConversation(
    target,
    bot.id,
    outside,
    offline,
    saved?.find(({ id }) => id === outside.id),
  );
  const fresh = useSheet();
  const { transcript, loading, retry, freshStart } = view;
  if (loading)
    return (
      <View className="p-4">
        <WorkingText>Loading the conversation</WorkingText>
      </View>
    );
  if (!transcript)
    return (
      <View className="flex-1 justify-end gap-3 bg-surface-grouped p-5">
        <Text className="text-title-lg font-bold text-fg">This conversation did not load</Text>
        {!offline && (
          <Button variant="primary" onPress={retry}>
            Try again
          </Button>
        )}
      </View>
    );
  return (
    <>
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
        outside
        botName={bot.name}
        freshStart={freshStart}
        onDone={fresh.cancel}
      />
    </>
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
}: {
  readonly bot: Pick<BotSummary, "name" | "avatar">;
  readonly outside: OutsideConversation;
  readonly transcript: OutsideTranscript;
  readonly offline: boolean;
  readonly now: number;
  readonly onStop: () => void;
  readonly stopping: boolean;
  readonly notStopped: boolean;
  readonly onFresh: () => void;
}) {
  const last = transcript.items.at(-1);
  const justReset = last?.kind === "system_notice" && last.code === "context_reset";
  return (
    <View className="flex-1 bg-surface-grouped" testID="bot-outside-conversation">
      <FlashList
        data={outsideMessages(transcript, bot.name)}
        keyExtractor={(item) => item.id}
        maintainVisibleContentPosition={{
          startRenderingFromBottom: true,
          autoscrollToBottomThreshold: 0.1,
        }}
        contentContainerClassName="p-4"
        ItemSeparatorComponent={() => <View className="h-5.5" />}
        renderItem={({ item }) =>
          item.kind === "notice" ? (
            <Text className="text-center text-label text-fg-subtle">{item.text}</Text>
          ) : (
            <View className="flex-row items-start gap-2.5">
              {item.bot ? (
                <BotAvatar {...bot.avatar} size="sm" />
              ) : (
                <View className="size-6 items-center justify-center rounded-full bg-fill-regular">
                  <Text className="text-label font-semibold text-fg-muted">
                    {Array.from(item.speaker)[0]?.toUpperCase()}
                  </Text>
                </View>
              )}
              <View className="min-w-0 flex-1 gap-0.5">
                <View className="flex-row items-baseline gap-2">
                  <Text className="shrink text-callout font-semibold text-fg">{item.speaker}</Text>
                  {!item.working && (
                    <Text className="text-label text-fg-muted">
                      {formatBotRelativeTime(item.createdAt, now)}
                    </Text>
                  )}
                </View>
                {item.activity.map((line) => (
                  <Text key={line} className="text-callout text-fg-muted">
                    {line}
                  </Text>
                ))}
                {item.text !== "" && <Text className="text-body text-fg">{item.text}</Text>}
                {item.working && (
                  <View className="flex-row items-center gap-1">
                    <WorkingText>{item.working}</WorkingText>
                    <Text className="text-callout text-fg-muted">
                      {Math.max(0, Math.floor((now - item.createdAt) / 1000))}s
                    </Text>
                  </View>
                )}
              </View>
            </View>
          )
        }
      />
      <View className="mx-4 mb-8 gap-3.5 rounded-card bg-surface-card px-4 py-4">
        {offline ? (
          <>
            <Text className="text-callout font-semibold text-fg">Computer offline</Text>
            <Text className="text-callout text-fg-muted">
              These are the last messages on this device. Newer ones show when the computer is back.
            </Text>
          </>
        ) : outside.ended ? (
          <>
            <Text className="text-callout font-semibold text-fg">This conversation has ended</Text>
            <Text className="text-callout text-fg-muted">
              {bot.name} no longer answers here. You can still read it.
            </Text>
          </>
        ) : (
          <>
            {notStopped ? (
              <Text className="text-callout text-fg-muted">
                {bot.name} was not stopped. Check the connection and try again.
              </Text>
            ) : (
              <Text className="text-callout text-fg-muted">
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

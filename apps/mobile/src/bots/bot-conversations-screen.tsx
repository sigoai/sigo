// The conversations of the owner with a Bot (IOSBotChat board, states `conversations*`, decision 0238, rule T23): a page
// between the Main conversation and each of the others. The Main conversation is on top, the others follow by their
// last message, and the archived ones are folded into one line at the end.
import {
  conversationRowLabel,
  conversationTime,
  type BotConversationRow,
} from "@sigo/bots/contract";
import { useState } from "react";
import { Pressable, ScrollView, Text, View } from "react-native";

import { usePageScrolled } from "../page-header/use-page-scrolled.ts";
import { useThemeColors } from "../platform/theme/useThemeColors.ts";
import { Button, ContextMenu, Icon, StateMark } from "../ui/index.ts";
import { BotChatFailure, BotChatLoading } from "./bot-chat-loading.tsx";
import { useBotChatHeader } from "./bot-chat-title.tsx";
import { useBotConversationMenu, type BotConversationMenu } from "./bot-conversation-changes.tsx";
import { BotConversationUnreadMark } from "./bot-conversation-unread-mark.tsx";
import { useBotConversation } from "./use-bot-conversation.ts";

export interface BotConversationsScreenProps {
  readonly service: URL;
  readonly environmentId: string;
  readonly environmentName: string;
  readonly online: boolean;
  readonly botId: string;
  readonly active: boolean;
  readonly now: number;
  readonly onOpenMain: () => void;
  readonly onOpen: (conversationId: string) => void;
  readonly onNew: () => void;
}

export function BotConversationsScreen({
  service,
  environmentId,
  environmentName,
  online,
  botId,
  active,
  now,
  onOpenMain,
  onOpen,
  onNew,
}: BotConversationsScreenProps) {
  const { scrolled, scrollProps } = usePageScrolled();
  const conv = useBotConversation({
    service,
    environmentId,
    botId,
    active,
    avoidWake: !online,
    environmentName,
    now,
    reading: false,
  });
  const [unfolded, setUnfolded] = useState(false);
  const [problem, setProblem] = useState<string | null>(null);
  const { rows, archived } = conv.conversations;
  const listed = conv.state.bot ?? conv.listedBot;
  const live = online && conv.readOnlySource !== "snapshot";
  const menu = useBotConversationMenu({
    target: conv.outsideTarget,
    botId,
    botName: listed?.name ?? "The Bot",
    conversation: conv.liveConversation,
    working: conv.working,
    onProblem: setProblem,
  });
  useBotChatHeader({
    name: listed?.name,
    side: { heading: "Conversations" },
    listed,
    place: { environmentName, online, quotaExhausted: Boolean(conv.quotaExhausted) },
    scrolled,
  });
  if (conv.failure) return <BotChatFailure failure={conv.failure} onRetry={conv.retry} />;
  if (!conv.state.bot)
    return (
      <View className="flex-1 bg-surface-grouped">
        <BotChatLoading waitingFor={environmentName} onRetry={conv.retry} />
      </View>
    );

  const row = (entry: BotConversationRow, isArchived = false) => (
    <ConversationRow
      key={entry.id}
      row={entry}
      archived={isArchived}
      now={now}
      // Nothing can be changed while the computer is away.
      menu={live && !entry.main ? menu : undefined}
      onOpen={() => (entry.main ? onOpenMain() : onOpen(entry.id))}
    />
  );
  return (
    <View className="flex-1 bg-surface-grouped" testID="bot-conversations">
      <ScrollView
        {...scrollProps}
        className="flex-1"
        contentContainerClassName="w-full max-w-[744px] self-center pb-4 pt-1.5"
      >
        {rows.map((entry) => row(entry))}
        {archived.length > 0 && (
          <Fold
            count={archived.length}
            unfolded={unfolded}
            onPress={() => setUnfolded(!unfolded)}
          />
        )}
        {unfolded && archived.map((entry) => row(entry, true))}
        {rows.length === 1 && archived.length === 0 && (
          <Text className="px-5 pt-2.5 text-body text-fg-muted">
            {`A new conversation keeps a subject apart. ${conv.state.bot.name} still knows its rules and what it remembers.`}
          </Text>
        )}
      </ScrollView>
      <View className="w-full max-w-[744px] self-center px-5 pb-2 pt-3">
        {problem !== null && (
          <Text accessibilityLiveRegion="polite" className="pb-2 text-body text-danger">
            {problem}
          </Text>
        )}
        <Button
          full
          variant="secondary"
          leftIcon="add"
          testID="bot-new-conversation"
          onPress={onNew}
        >
          New conversation
        </Button>
      </View>
      {menu.sheets}
    </View>
  );
}

function ConversationRow({
  row,
  archived,
  now,
  menu,
  onOpen,
}: {
  readonly row: BotConversationRow;
  readonly archived: boolean;
  readonly now: number;
  readonly menu: BotConversationMenu | undefined;
  readonly onOpen: () => void;
}) {
  const { id, mark, name, preview } = row;
  const label = conversationRowLabel(row, archived);
  const testID = `bot-conversation-row-${id}`;
  const content = (
    <View className="min-h-[68px] justify-center gap-0.5 bg-surface-grouped px-5 py-2.5">
      <View className="flex-row items-center gap-2.5">
        {/* Not read is a weight here, and the dot of Done at the end of the row (decision 0238). */}
        <Text
          numberOfLines={1}
          className={`min-w-0 flex-1 text-title ${mark === "unread" ? "font-semibold" : ""} ${archived ? "text-fg-muted" : "text-fg"}`}
        >
          {name}
        </Text>
        {(mark === "needs" || mark === "working") && <StateMark state={mark} />}
        <BotConversationUnreadMark unread={mark === "unread"} />
        {!mark && row.lastActivityAt > 0 && (
          <Text className="shrink-0 text-body tabular-nums text-fg-muted">
            {conversationTime(row.lastActivityAt, now)}
          </Text>
        )}
      </View>
      {preview !== "" && (
        <Text
          numberOfLines={1}
          className={`text-body ${mark === "needs" ? "text-fg" : "text-fg-muted"}`}
        >
          {preview}
        </Text>
      )}
    </View>
  );
  if (!menu)
    return (
      <Pressable
        testID={testID}
        accessibilityRole="button"
        accessibilityLabel={label}
        onPress={onOpen}
        className="active:opacity-70"
      >
        {content}
      </Pressable>
    );
  return (
    <ContextMenu
      testID={testID}
      title={name}
      accessibilityLabel={label}
      actions={menu.rowActions(archived)}
      onAction={(change) => menu.run(change, { id, name, archived })}
      onPress={onOpen}
    >
      {content}
    </ContextMenu>
  );
}

function Fold({
  count,
  unfolded,
  onPress,
}: {
  readonly count: number;
  readonly unfolded: boolean;
  readonly onPress: () => void;
}) {
  const colors = useThemeColors();
  return (
    <Pressable
      testID="bot-archived-conversations"
      accessibilityRole="button"
      accessibilityLabel={`Archived, ${count}`}
      accessibilityState={{ expanded: unfolded }}
      onPress={onPress}
      className="mt-2 min-h-[50px] flex-row items-center gap-2 px-5 active:opacity-70"
    >
      <Text className="flex-1 text-body text-fg-muted">Archived</Text>
      <Text className="text-body text-fg-muted">{count}</Text>
      <Icon
        accessible={false}
        name={unfolded ? "chevron-down" : "chevron-forward"}
        size={16}
        color={colors.fgMuted}
      />
    </Pressable>
  );
}

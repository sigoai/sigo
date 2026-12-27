import { formatBotRelativeTime, type OutsideConversation } from "@sigo/bots/contract";
import { useOutsideList, type BotActionTarget } from "@sigo/bots/headless";
import { Text, Pressable, View } from "react-native";

import {
  Sheet,
  SheetHeader,
  SheetScrollView,
  StatusDot,
  type SheetController,
} from "../ui/index.ts";

interface OutsideListProps {
  readonly botName: string;
  readonly conversations: readonly OutsideConversation[];
  readonly offline: boolean;
  readonly now: number;
}

export function BotOutsideSheet({
  controller,
  botId,
  target,
  ...props
}: OutsideListProps & {
  readonly controller: SheetController<string>;
  readonly botId: string;
  readonly target: BotActionTarget | undefined;
}) {
  return (
    <Sheet controller={controller} size="two-detent">
      <SheetHeader title="Outside conversations" />
      <SheetScrollView>
        {target ? (
          <LiveOutsideList {...props} target={target} botId={botId} onOpen={controller.confirm} />
        ) : (
          <BotOutsideList {...props} onOpen={controller.confirm} />
        )}
      </SheetScrollView>
    </Sheet>
  );
}

function LiveOutsideList({
  target,
  botId,
  ...props
}: OutsideListProps & {
  readonly target: BotActionTarget;
  readonly botId: string;
  readonly onOpen: (id: string) => void;
}) {
  const conversations = useOutsideList(target, botId, props.conversations, props.offline, true);
  return <BotOutsideList {...props} conversations={conversations} />;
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

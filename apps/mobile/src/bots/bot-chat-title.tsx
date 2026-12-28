// Who this is and where it works, in the bar of a Bot's chat (IOSBotChat board, decision 0220).
import type { BotSummary } from "@sigo/bots/contract";
import { Text, View } from "react-native";

import { BotAvatar } from "../ui/index.ts";

export function BotChatTitle({
  bot,
  place,
}: {
  readonly bot: Pick<BotSummary, "name" | "avatar">;
  readonly place: string;
}) {
  return (
    <View
      testID="bot-chat-title"
      accessible
      accessibilityRole="header"
      accessibilityLabel={`${bot.name}, ${place}`}
      className="min-h-[44px] max-w-[250px] flex-row items-center gap-[10px]"
    >
      <BotAvatar seed={bot.avatar.seed} tone={bot.avatar.tone} size="sm" />
      <View className="min-w-0 shrink">
        <Text numberOfLines={1} className="text-title font-semibold text-fg">
          {bot.name}
        </Text>
        <Text numberOfLines={1} className="text-label text-fg-muted">
          {place}
        </Text>
      </View>
    </View>
  );
}

/** Where the Bot works, and what keeps it from working, in the words of the Web page. */
export function botPlace({
  bot,
  environmentName,
  quotaExhausted,
  online,
}: {
  readonly bot: Pick<BotSummary, "runtime" | "status">;
  readonly environmentName: string;
  readonly quotaExhausted: boolean;
  readonly online: boolean;
}): string {
  const where = bot.runtime === "cloud" ? "Cloud computer" : environmentName;
  if (quotaExhausted) return `${where} · paused`;
  if (bot.status === "paused") return "Paused";
  // A Cloud computer that sleeps wakes up by itself.
  return online || bot.runtime === "cloud" ? where : `${where} · offline`;
}

// Who this is and where it works, in the bar of a Bot's chat (IOSBotChat board, decision 0225).
import type { BotSummary } from "@sigo/bots/contract";
import { Text, View } from "react-native";

import { usePageHeader } from "../page-header/page-header-slot.tsx";
import type { PageHeaderItem } from "../page-header/page-header.ts";
import { BotAvatar } from "../ui/index.ts";
import type { BotHomeController } from "./use-bot-home.ts";

export function BotChatTitle({
  bot,
  heading = bot.name,
  place,
  narrow = false,
}: {
  readonly bot: Pick<BotSummary, "name" | "avatar">;
  /** Two buttons stand beside it, not one. */
  readonly narrow?: boolean;
  /** A page of the Bot that is not its Main conversation says its own name. */
  readonly heading?: string;
  readonly place: string;
}) {
  return (
    <View
      testID="bot-chat-title"
      accessible
      accessibilityRole="header"
      accessibilityLabel={`${heading}, ${place}`}
      className={`min-h-[44px] flex-row items-center gap-[10px] ${narrow ? "max-w-[200px]" : "max-w-[250px]"}`}
    >
      <BotAvatar seed={bot.avatar.seed} tone={bot.avatar.tone} size="sm" />
      <View className="min-w-0 shrink">
        <Text numberOfLines={1} className="text-title font-semibold text-fg">
          {heading}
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

type Place = Omit<Parameters<typeof botPlace>[0], "bot">;

/** Under the name of a conversation, or of their list: `Iris on Cloud computer`. */
function conversationPlace(bot: BotSummary, place: Place): string {
  return bot.status === "paused" && !place.quotaExhausted
    ? `${bot.name} · paused`
    : `${bot.name} on ${botPlace({ bot, ...place })}`;
}

/**
 * The bar of a page of a Bot. The Main conversation has the way to the other conversations, and to Tasks and Settings.
 * The list of conversations and a Side conversation have their own name, and a Side conversation has its menu.
 */
export function useBotChatHeader({
  name,
  side,
  listed,
  place,
  main,
  scrolled,
}: {
  readonly name: string | undefined;
  /** This page is not the Main conversation. */
  readonly side?:
    | { readonly heading: string; readonly menu?: PageHeaderItem | undefined }
    | undefined;
  readonly listed: BotSummary | undefined;
  readonly place: Place;
  readonly main?:
    | {
        readonly home: BotHomeController;
        /** How many other conversations were answered and not opened since. */
        readonly notRead: number;
        readonly onOpenConversations: () => void;
      }
    | undefined;
  readonly scrolled: boolean;
}) {
  // Pinned native bar (decision 0126): the narrow stack or the iPad detail column shows a standard bar from the first
  // frame; this page adds who the Bot is, where it works, and what can be opened from here.
  const title = side?.heading ?? name;
  let right: readonly PageHeaderItem[] | undefined;
  if (side) right = side.menu && [side.menu];
  else if (main) {
    const { home, notRead, onOpenConversations } = main;
    right = [
      {
        kind: "button",
        icon: "chatbubbles-outline",
        accessibilityLabel: notRead ? `Conversations, ${notRead} not read` : "Conversations",
        testID: "bot-chat-conversations",
        onPress: onOpenConversations,
        ...(notRead > 0 && { mark: "done" }),
      },
      {
        kind: "button",
        icon: "ellipsis-horizontal",
        accessibilityLabel: "Tasks and Settings",
        testID: "bot-chat-more",
        onPress: () => (home.columnOpen ? home.close() : home.open({ page: "tasks" })),
      },
    ];
  }
  return usePageHeader({
    ...(title !== undefined && { title }),
    ...(listed && {
      titleView: (
        <BotChatTitle
          bot={listed}
          heading={title ?? listed.name}
          narrow={!side}
          place={side ? conversationPlace(listed, place) : botPlace({ bot: listed, ...place })}
        />
      ),
    }),
    ...(right && { right }),
    // The name of the page before this one would leave no room for its own.
    ...(side && { backTitleVisible: false }),
    scrolled,
  });
}

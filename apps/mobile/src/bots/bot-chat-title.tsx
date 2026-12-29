// The bar of a Bot's chat (IOSBotChat board, decisions 0225 and 0234): who this is and where it works at the left, and
// one button with everything else.
import type { BotSummary } from "@sigo/bots/contract";

import { usePageHeader } from "../page-header/page-header-slot.tsx";
import { useMobilePlatform } from "../platform/theme/themeState.ts";
import { BotAvatar, PageTitle } from "../ui/index.ts";

/**
 * Pinned native bar (decision 0126): the narrow stack or the iPad detail column shows a standard bar from the first
 * frame; this page adds who the Bot is, where it works, and the way to its Tasks and Settings.
 */
export function useBotChatBar({
  name,
  bot,
  place,
  onMore,
  scrolled,
}: {
  readonly name: string | undefined;
  readonly bot: Pick<BotSummary, "name" | "avatar"> | undefined;
  readonly place: string | undefined;
  readonly onMore: (() => void) | undefined;
  readonly scrolled: boolean;
}) {
  const android = useMobilePlatform() === "android";
  const who = bot && (
    <PageTitle
      testID="bot-chat-title"
      mark={<BotAvatar seed={bot.avatar.seed} tone={bot.avatar.tone} size="bar" />}
      title={bot.name}
      subtitle={place}
    />
  );
  return usePageHeader({
    ...(name !== undefined && { title: name }),
    ...(who && (android ? { titleView: who } : { title: "", leadingView: who })),
    ...(onMore && {
      right: [
        {
          kind: "button",
          icon: "ellipsis-vertical",
          accessibilityLabel: "Tasks and Settings",
          testID: "bot-chat-more",
          glass: false,
          onPress: onMore,
        },
      ],
    }),
    scrolled,
  });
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

// The bar of a Bot's chat (IOSBotChat board, decisions 0225 and 0234): who this is and where it works at the left, and
// the ways to its other conversations and to everything else.
import { isBotWorking, type BotSummary } from "@sigo/bots/contract";

import { usePageHeader } from "../page-header/page-header-slot.tsx";
import type { PageHeaderItem } from "../page-header/page-header.ts";
import { useMobilePlatform } from "../platform/theme/themeState.ts";
import { BotAvatar, PageTitle } from "../ui/index.ts";
import type { BotHomeController } from "./use-bot-home.ts";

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
 * The bar of a page of a Bot. The Main conversation has the way to the other conversations, and to Tasks, About and
 * Settings.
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
  const android = useMobilePlatform() === "android";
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
        glass: false,
        onPress: onOpenConversations,
        ...(notRead > 0 && { mark: "done" }),
      },
      {
        kind: "button",
        icon: "ellipsis-vertical",
        accessibilityLabel: "Tasks, About and Settings",
        testID: "bot-chat-more",
        glass: false,
        onPress: () => home.open(),
      },
    ];
  }
  // A Side conversation and the list of them are named after themselves, so nothing there stands for the Bot.
  const working = !side && listed !== undefined && isBotWorking(listed, place);
  const at =
    listed && (side ? conversationPlace(listed, place) : botPlace({ bot: listed, ...place }));
  const subtitle = working ? "Working" : at;
  const who = listed && (
    <PageTitle
      testID="bot-chat-title"
      mark={
        // It stands still: the mark beside what the Bot does now is the one that moves (decision 0279).
        <BotAvatar seed={listed.avatar.seed} tone={listed.avatar.tone} size="bar" />
      }
      title={title ?? listed.name}
      subtitle={subtitle}
      buttons={side ? 1 : 2}
    />
  );
  return usePageHeader({
    ...(title !== undefined && { title }),
    ...(who && (android ? { titleView: who } : { title: "", leadingView: who })),
    ...(right && { right }),
    // The name of the page before this one would leave no room for its own.
    ...(side && { backTitleVisible: false }),
    scrolled,
  });
}

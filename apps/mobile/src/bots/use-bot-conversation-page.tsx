// What a page of a Bot's chat adds for the conversation that it shows (decision 0238): its bar, the menu of a Side
// conversation, and the ways to the other pages.
import { NEW_BOT_CONVERSATION, type BotSummary } from "@sigo/bots/contract";
import { useEffect, useEffectEvent, type ReactNode } from "react";

import { useBotChatHeader } from "./bot-chat-title.tsx";
import { useBotConversationMenu } from "./bot-conversation-changes.tsx";
import type { BotConversationActions } from "./use-bot-conversation.ts";
import type { BotHomeController } from "./use-bot-home.ts";

/** The ways between the conversations of a Bot, each of which is a page of its own (rule T23). */
export interface BotConversationRoutes {
  readonly openList: () => void;
  /** The first message was sent: `New conversation` is the conversation with this ID from now on. */
  readonly opened: (conversationId: string) => void;
  /** The linked card is in this Side conversation, whose page takes the place of Main. */
  readonly moveTo: (conversationId: string) => void;
  /** The Bot has no such conversation: its Main conversation says so. */
  readonly gone: () => void;
  readonly leave: () => void;
}

export function useBotConversationPage({
  conversation,
  conv,
  routes,
  botId,
  name,
  listed,
  place,
  live,
  home,
  scrolled,
  onProblem,
}: {
  /** The Side conversation of this page, or `NEW_BOT_CONVERSATION`. None is the Main conversation. */
  readonly conversation: string | undefined;
  readonly conv: BotConversationActions;
  readonly routes: BotConversationRoutes;
  readonly botId: string;
  readonly name: string | undefined;
  readonly listed: BotSummary | undefined;
  readonly place: Parameters<typeof useBotChatHeader>[0]["place"];
  /** The computer answers, so a conversation can be changed. */
  readonly live: boolean;
  readonly home: BotHomeController;
  readonly scrolled: boolean;
  readonly onProblem: (text: string | null) => void;
}): {
  readonly barInset: number;
  /** The next message brings this conversation back to the list. */
  readonly archived: boolean;
  readonly sheets: ReactNode;
} {
  const { open, cardSide, conversations, state } = conv;
  const summary = open?.kind === "side" ? open.summary : undefined;
  const archived = summary !== undefined && summary.archivedAt !== null;
  const menu = useBotConversationMenu({
    target: conv.outsideTarget,
    botId,
    botName: name ?? "The Bot",
    conversation: conv.liveConversation,
    working: conv.working,
    onDeleted: routes.leave,
    onProblem,
  });
  let heading = name ?? "Bot";
  // Until the list names it, a conversation reads as the one that was just begun.
  if (open?.kind === "side" || open?.kind === "new" || conversation === NEW_BOT_CONVERSATION)
    heading = summary?.title ?? "New conversation";
  const { barInset } = useBotChatHeader({
    name,
    listed,
    place,
    side:
      conversation === undefined
        ? undefined
        : {
            heading,
            menu:
              live && summary
                ? menu.barMenu({ id: summary.id, name: summary.title, archived })
                : undefined,
          },
    main: state.bot && {
      home,
      notRead: conversations.notRead,
      onOpenConversations: routes.openList,
    },
    scrolled,
  });
  const gone = open?.kind === "gone" && menu.deleting !== open.id;
  const follow = useEffectEvent(() => {
    if (gone) routes.gone();
    else if (cardSide) routes.moveTo(cardSide);
  });
  useEffect(() => {
    if (gone || cardSide) follow();
  }, [gone, cardSide]);
  return { barInset, archived, sheets: menu.sheets };
}

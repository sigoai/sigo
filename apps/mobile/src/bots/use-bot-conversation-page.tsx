// What a page of a Bot's chat adds for the conversation that it shows (decision 0238): its bar, the menu of a Side
// conversation, and the ways to the other pages.
import { NEW_BOT_CONVERSATION, type BotPlace, type BotSummary } from "@sigo/bots/contract";
import { useLeaveGoneConversation } from "@sigo/bots/headless";
import { useEffect, useEffectEvent, useState, type ReactNode } from "react";

import { useSheet } from "../ui/index.ts";
import { useBotChatHeader } from "./bot-chat-title.tsx";
import type { BotChatTopProps } from "./bot-chat-top.tsx";
import { useBotConversationMenu } from "./bot-conversation-changes.tsx";
import { BotFreshStartSheet } from "./bot-fresh-start-sheet.tsx";
import type { BotConversationActions } from "./use-bot-conversation.ts";
import type { BotHomeController } from "./use-bot-home.ts";

/** The ways between the conversations of a Bot, each of which is a page of its own (rule T24). */
export interface BotConversationRoutes {
  readonly openList: () => void;
  /** The first message was sent: `New conversation` is the conversation with this ID from now on. */
  readonly opened: (conversationId: string) => void;
  /** The linked card is in this Side conversation, whose page takes the place of Main. */
  readonly moveTo: (conversationId: string) => void;
  /** A link of what is written here leads to this place of the same Bot. */
  readonly goTo: (place: BotPlace) => void;
  /** The Bot has no such conversation: its Main conversation says so. */
  readonly gone: () => void;
  /** `Show in chat` on a Task: what it asks and its results are in the Main conversation. */
  readonly showTask: (taskId: string) => void;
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
  /** Nothing says yet where a message would go, so none can be written. */
  readonly unknown: boolean;
  /** The next message brings this conversation back to the list. */
  readonly archived: boolean;
  /** Where the card at the bottom leads to. */
  readonly ways: Pick<BotChatTopProps, "onOpenSettings" | "onOpenModel" | "onStartFresh">;
  readonly sheets: ReactNode;
} {
  const { open, cardSide, conversations, state } = conv;
  const summary = open?.kind === "side" ? open.summary : undefined;
  const archived = summary !== undefined && summary.archivedAt !== null;
  const menu = useBotConversationMenu({
    target: conv.target,
    botId,
    botName: name ?? "The Bot",
    conversation: conv.liveConversation,
    working: conv.working,
    onDeleted: routes.leave,
    onProblem,
  });
  const freshSheet = useSheet();
  const [askedOf, setAskedOf] = useState<string>();
  const freshIn = askedOf ?? state.bot?.ownerConversationId ?? botId;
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
  // The sheet that deleted a conversation leaves its page once it is closed.
  useLeaveGoneConversation(open, menu.deleting, (byOwner) => {
    if (!byOwner) routes.gone();
  });
  const follow = useEffectEvent(routes.moveTo);
  useEffect(() => {
    if (cardSide) follow(cardSide);
  }, [cardSide]);
  const unknown = open?.kind === "unknown" || open?.kind === "gone";
  return {
    barInset,
    unknown,
    archived,
    ways: {
      onOpenSettings: () => home.open({ page: "settings" }),
      onOpenModel: () => home.open({ page: "model" }),
      onStartFresh({ conversationId }) {
        conv.freshStartIn(conversationId).reset();
        setAskedOf(conversationId);
        void freshSheet.present();
      },
    },
    sheets: (
      <>
        {menu.sheets}
        <BotFreshStartSheet
          controller={freshSheet}
          botName={name ?? "The Bot"}
          place={freshIn === state.bot?.ownerConversationId ? "main" : "side"}
          freshStart={conv.freshStartIn(freshIn)}
          onDone={() => freshSheet.cancel()}
        />
      </>
    ),
  };
}

/** The Task that the person went to, here or with `Show in chat` on another page of the Bot. */
export function useShownTask(asked: { readonly id: string } | undefined) {
  const [last, setLast] = useState(asked);
  const [taskId, setTaskId] = useState(asked?.id);
  if (asked !== last) {
    setLast(asked);
    if (asked) setTaskId(asked.id);
  }
  return [taskId, setTaskId] as const;
}

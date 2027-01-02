import {
  isBotFirstMessageState,
  localTaskHome,
  workOfConversation,
  type BotDecisionCardView,
  type BotSummary,
} from "@sigo/bots/contract";
import { asksInCard } from "@sigo/bots/headless";

import type { BotHomeRequest } from "./bot-home-view.ts";
import type { TimelineMemory } from "./bot-memory-lines.tsx";
import type { BotPanelHost } from "./bot-panel-host.ts";
import type { useBotConversation, useBotLocalTasks } from "./bots-api.ts";
import type { useBotChatHandlers } from "./use-bot-chat-handlers.ts";
import type { useBotHome } from "./use-bot-home.ts";
import type {
  BotConversationAddress,
  useBotPageConversation,
} from "./use-bot-page-conversation.ts";

export interface BotPageProps {
  readonly environmentId: string;
  readonly botId: string;
  /** The shell that shows the command for Bot home itself, such as the Desktop View menu. */
  readonly panelHost?: BotPanelHost | undefined;
  readonly request?: BotHomeRequest | undefined;
  /** What a link, such as the one in a chat app, asks the person to decide. */
  readonly decision?: string | undefined;
  /** Where the shell keeps which conversation is open. Without it the page keeps that itself. */
  readonly address?: BotConversationAddress | undefined;
}

/** Nobody wrote to the Bot, and neither a Routine nor a Local Task has something to show. */
export function isFirstPage(
  main: Parameters<typeof isBotFirstMessageState>[0],
  { conversations }: Pick<ReturnType<typeof useBotPageConversation>, "conversations">,
  localTasks: Pick<ReturnType<typeof useBotLocalTasks>, "failed" | "tasks">,
): boolean {
  return (
    !conversations.some(({ hit }) => hit.state.kind === "reported") &&
    !localTasks.failed &&
    !localTasks.tasks?.length &&
    isBotFirstMessageState(main)
  );
}

/** What the name of the Bot and its panel are about. */
export function pageFrame(
  home: ReturnType<typeof useBotHome>,
  { routine, list }: Pick<ReturnType<typeof useBotPageConversation>, "routine" | "list">,
  panelHost: BotPanelHost | undefined,
) {
  return {
    open: home.open,
    onOpenChange(open: boolean) {
      // Over the conversation of a Routine, the name is the one of the Routine.
      if (open && routine) home.show({ page: "routines", routineId: routine.hit.routineId });
      else home.setOpen(open);
    },
    notRead: list.notRead,
    panelHost,
  };
}

/** What the Bot remembers, for the lines in its conversations that say what it changed there. */
export function pageMemory(
  documents: TimelineMemory["documents"],
  home: Pick<ReturnType<typeof useBotHome>, "show">,
  {
    handleUndoMemory,
    undoing,
  }: Pick<ReturnType<typeof useBotChatHandlers>, "handleUndoMemory" | "undoing">,
  live: boolean,
): TimelineMemory {
  return {
    documents,
    onOpen: () => home.show({ page: "memory" }),
    onUndo: live ? handleUndoMemory : undefined,
    undoing,
  };
}

/** The Local Tasks of the Bot, and what of them the open conversation shows and asks. */
export function workOfPage(
  bot: BotSummary,
  localTasks: ReturnType<typeof useBotLocalTasks>,
  view: ReturnType<typeof useBotConversation>["view"],
  {
    conversation,
    cards,
    now,
    offline,
    ...asked
  }: {
    readonly conversation: string | undefined;
    readonly cards: readonly BotDecisionCardView[];
    readonly now: number;
    /** The computer, while it is away. */
    readonly offline: string | undefined;
  } & Parameters<typeof asksInCard>[2],
) {
  const here = workOfConversation(conversation, localTasks, view);
  return {
    taskHome: localTaskHome(localTasks.tasks ?? [], { agent: bot.agentDriver, now, offline }),
    here,
    asks: asksInCard(cards, here.cards, asked),
  };
}

/** Why the answer to the card above the message field was not taken. */
export function answerProblemOf(
  { variables, data, isError }: ReturnType<typeof useBotConversation>["answerDecision"],
  cardId: string | undefined,
): string | undefined {
  if (variables?.cardId === cardId && data?.ok === false) return data.detail;
  return isError ? "Not sent. Try again." : undefined;
}

/** Whether a Bot that has been read is there. Undefined when that is not known. */
export function botPresence(
  failure: string | undefined,
  read: boolean,
): "there" | "gone" | undefined {
  if (failure === "not_found") return "gone";
  return failure === undefined && read ? "there" : undefined;
}

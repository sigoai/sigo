import { isBotFirstMessageState } from "@sigo/bots/contract";

import type { BotHomeRequest } from "./bot-home-view.ts";
import type { BotPanelHost } from "./bot-panel-host.ts";
import type { useBotConversation, useBotLocalTasks } from "./bots-api.ts";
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

// What the page of a Bot's chat takes from the shell that shows it.
import { isBotFirstMessageState, type BotPlace } from "@sigo/bots/contract";
import type { TerminalReference } from "@sigo/terminals/contract";

import type { VoiceDictationBackend } from "../dictation/voice-dictation.ts";
import type { ChatNext } from "../ui/patterns/chat-thread/ChatNextStep.tsx";
import type { BotConversationRoutes } from "./use-bot-conversation-page.tsx";
import type { BotConversationActions } from "./use-bot-conversation.ts";

export interface BotChatScreenProps {
  readonly service: URL;
  readonly environmentId: string;
  readonly environmentName: string;
  /** The name a notification gave, until the Bot itself is read. */
  readonly botName?: string | undefined;
  /** The Side conversation of this page, or `NEW_BOT_CONVERSATION`. None is the Main conversation. */
  readonly conversation?: string | undefined;
  /** Main took the place of a conversation that no longer exists. */
  readonly conversationGone?: boolean | undefined;
  /** The Task to show in this chat, after `Show in chat` on another page of the Bot. */
  readonly task?: { readonly id: string } | undefined;
  readonly routes: BotConversationRoutes;
  /** What a link, such as the one in a chat app, asks the person to decide. */
  readonly decision?: string | undefined;
  /** The place that a link leads to on this page. */
  readonly link?: BotPlace | undefined;
  /** The Outside conversation to open first. */
  readonly initialOutside?: string | undefined;
  readonly online?: boolean | undefined;
  readonly quotaExhausted?: boolean | undefined;
  readonly resetTimeLabel?: string | undefined;
  readonly botId: string;
  readonly active: boolean;
  readonly now: number;
  readonly onOpenTerminal: (reference: TerminalReference, title?: string) => void;
  readonly onOpenBot?: ((id: string) => void) | undefined;
  readonly onDeleted?: (() => void) | undefined;
  readonly onViewPlans?: (() => void) | undefined;
  readonly onMoveBackToLocal?: (() => void) | undefined;
  /** What else waits for the person, offered after an answer; without it the way back to Terminals (rule A11). */
  readonly next?: ChatNext | undefined;
  /** Left out where the list stays beside the chat. */
  readonly onHome?: (() => void) | undefined;
  /** Injectable voice dictation backend for deterministic component tests. */
  readonly voiceBackend?: VoiceDictationBackend | undefined;
}

/** Nobody wrote to the Bot in its Main conversation, and it has no Local Task to show. */
export function isFirstPage({
  localTasks,
  state: { bot, items, activeTurn },
  hasEarlierMessages,
}: BotConversationActions): boolean {
  return (
    !localTasks.failed &&
    !localTasks.tasks?.length &&
    isBotFirstMessageState({
      responsibility: bot?.responsibility,
      items,
      activeTurn,
      hasEarlierMessages,
    })
  );
}

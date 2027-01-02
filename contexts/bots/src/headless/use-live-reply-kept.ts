import { useStore } from "@sigo/state/react";

import { botTurnConversation, type BotConversationStore } from "../client.ts";
import { isLiveReplyKept } from "../contract.ts";

/** See `isLiveReplyKept`. The page knows a turn without its text, so this asks the store. */
export function useLiveReplyKept(
  conversation: BotConversationStore,
  turnId: string | undefined,
): boolean {
  return useStore(conversation.store, ({ live }) => {
    const running = turnId === undefined ? undefined : botTurnConversation(live, turnId);
    return Boolean(running?.activeTurn && isLiveReplyKept(running.items, running.activeTurn));
  });
}

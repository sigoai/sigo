import { useShallow, useStore } from "@sigo/state/react";

import { botTurnConversation, type BotConversationStore } from "../client.ts";
import { turnProgress, type TurnProgress } from "../contract.ts";

/** What the turn that runs says about the messages that came during it. It does not change with each piece of text. */
export function useTurnProgress(
  conversation: BotConversationStore,
  turnId: string | undefined,
): TurnProgress {
  return useStore(
    conversation.store,
    useShallow(({ live, online }) =>
      turnProgress(
        online && turnId !== undefined ? botTurnConversation(live, turnId)?.activeTurn : undefined,
      ),
    ),
  );
}

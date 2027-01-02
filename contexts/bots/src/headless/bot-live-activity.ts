import { useShallow, useStore } from "@sigo/state/react";

import { botTurnConversation, type BotConversationStore } from "../client.ts";
import { botNow, type BotNow } from "../contract.ts";

/** What the Bot does now in a turn that runs here. */
export function useBotNow(conversation: BotConversationStore, turnId: string): BotNow | undefined {
  return useStore(
    conversation.store,
    useShallow(({ live, online }) => {
      const turn = online ? botTurnConversation(live, turnId)?.activeTurn : undefined;
      return turn ? botNow(turn.parts) : undefined;
    }),
  );
}

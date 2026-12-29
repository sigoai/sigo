import { useShallow, useStore } from "@sigo/state/react";

import type { BotConversationStore } from "../client.ts";

/** What the conversation state of a Bot's page knows of its conversations beyond their list. */
export function useBotConversationActivity(
  conversation: BotConversationStore,
  /** The conversation that an address names. */
  requested: string | undefined,
): {
  /** The conversations in which the Bot answers now. */
  readonly working: readonly string[];
  /** Whether messages of the requested conversation are held here, such as the one that just opened it. */
  readonly held: boolean;
} {
  const working = useStore(
    conversation.store,
    useShallow(({ live, online }) =>
      online
        ? Object.entries(live.conversations).flatMap(([id, { activeTurn }]) =>
            activeTurn ? [id] : [],
          )
        : [],
    ),
  );
  const held = useStore(
    conversation.store,
    ({ live }) => requested !== undefined && Object.hasOwn(live.conversations, requested),
  );
  return { working, held };
}

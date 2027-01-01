import type { BotConversationStore } from "../client.ts";
import type { LocalTask } from "../contract.ts";
import type { BotActionTarget } from "./bot-actions.ts";
import { useOwnerConversation, type OwnerConversation } from "./use-owner-conversation.ts";

/**
 * What the owner and the Bot say to each other about one Task (ADR-0116). It is read on the page of the Task and in no
 * list of conversations, and what stands there is marked read.
 */
export function useTaskConversation(
  target: BotActionTarget,
  botId: string,
  conversation: BotConversationStore,
  { conversationId }: Pick<LocalTask, "conversationId">,
  options: {
    readonly online: boolean;
    readonly newOperationId: () => string;
    /** Whether a person looks at the page of the Task now. */
    readonly reading: boolean;
  },
): OwnerConversation {
  return useOwnerConversation(
    target,
    botId,
    conversation,
    { id: conversationId, source: "own" },
    options,
  );
}

import type { BotConversationStore } from "../client.ts";
import {
  messageDelivery,
  messageKey,
  type BotConversationItem,
  type BotMessageDelivery,
  type LocalTask,
  type MessageWait,
  type OwnerMessageItem,
  type WaitingMessages,
} from "../contract.ts";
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
    /** What keeps a message on this device while the computer is not online. */
    readonly waitsFor: MessageWait;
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

/**
 * Splits what was said about a Task. What the computer has and no model answers yet stands with the message field, where
 * it says what it waits for and can be changed. The rest is what happened.
 */
export function splitTaskMessages(
  items: readonly BotConversationItem[] | undefined,
  { list, canceled }: Pick<WaitingMessages, "list" | "canceled">,
): {
  readonly held: readonly {
    readonly item: OwnerMessageItem;
    readonly delivery: BotMessageDelivery;
  }[];
  readonly past: readonly BotConversationItem[] | undefined;
} {
  if (!items) return { held: [], past: undefined };
  const waits = new Map(list.map((message) => [message.id, message]));
  const isHeld = (item: BotConversationItem): item is OwnerMessageItem =>
    (item.kind === "user_message" && waits.has(messageKey(item))) ||
    (item.kind === "canceled_message" && canceled?.has(messageKey(item)) === true);
  return {
    held: items.filter(isHeld).map((item) => ({
      item,
      delivery: messageDelivery(item, items, [], waits.get(messageKey(item))),
    })),
    past: items.filter((item) => !isHeld(item)),
  };
}

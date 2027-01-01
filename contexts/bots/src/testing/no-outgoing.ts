import type { BotMessageDelivery, OutgoingMessage, WaitingMessage } from "../contract.ts";

/** A conversation in which nothing is on its way, for tests of what shows one (`OutgoingConversation`). */
export const noOutgoing = {
  messages: [] as readonly OutgoingMessage[],
  deliveryOf: (): BotMessageDelivery => ({ state: "delivered" }),
  waiting: {
    list: [] as readonly WaitingMessage[],
    hold: async (): Promise<boolean> => true,
    release: (): void => undefined,
    change: async (): Promise<boolean> => true,
    cancel: async (): Promise<boolean> => true,
    restore: async (): Promise<boolean> => true,
    settle: (): void => undefined,
    confirm: async (): Promise<boolean> => true,
  },
  sending: false,
  say: async (): Promise<"sent"> => "sent",
  sendAgain: (): void => undefined,
};

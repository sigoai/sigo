import type { BotMessageDelivery, OutgoingMessage, WaitingMessage } from "../contract.ts";

/** A conversation in which nothing is on its way, for tests of what shows one (`OutgoingConversation`). */
export const noOutgoing = {
  messages: [] as readonly OutgoingMessage[],
  deliveryOf: (): BotMessageDelivery => ({ state: "delivered" }),
  waiting: {
    list: [] as readonly WaitingMessage[],
    hold: async (): Promise<"done"> => "done",
    release: (): void => undefined,
    change: async (): Promise<"done"> => "done",
    cancel: async (): Promise<"done"> => "done",
    restore: async (): Promise<"done"> => "done",
    settle: (): void => undefined,
    confirm: async (): Promise<"done"> => "done",
  },
  sending: false,
  say: async (): Promise<"sent"> => "sent",
  sendAgain: (): void => undefined,
};

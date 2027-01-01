import type { OutgoingMessage } from "../contract.ts";

/** A conversation in which nothing is on its way, for tests of what shows one (`OutgoingConversation`). */
export const noOutgoing = {
  messages: [] as readonly OutgoingMessage[],
  sending: false,
  say: async (): Promise<"sent"> => "sent",
  sendAgain: (): void => undefined,
  takeBack: (): void => undefined,
};

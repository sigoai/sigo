import { expect, it } from "vitest";

import type { BotConversationItem } from "../contract.ts";
import {
  addBotConversationItems,
  botConversationContent,
  initialBotConversationsState,
} from "./conversation-reducer.ts";

const said = (id: string, seq: number): BotConversationItem => ({
  kind: "user_message",
  id,
  botId: "iris",
  conversationId: "main",
  seq,
  turnId: "turn",
  text: id,
  attachments: [],
  createdAt: 1,
});

it("a message that moved below what was read before it gets its new place when it is read again", () => {
  const read = (state = initialBotConversationsState(), ...items: BotConversationItem[]) =>
    addBotConversationItems(state, "main", items);
  const order = (state: ReturnType<typeof read>) =>
    botConversationContent(state, "main").items.map(({ id }) => id);
  const before = read(undefined, said("first", 1), said("joined", 2));
  const after = read(before, said("first", 1), said("text", 3), said("joined", 4));
  expect(order(after)).toEqual(["first", "text", "joined"]);
  // An old copy that comes late does not move it back.
  expect(order(read(after, said("joined", 2)))).toEqual(["first", "text", "joined"]);
});

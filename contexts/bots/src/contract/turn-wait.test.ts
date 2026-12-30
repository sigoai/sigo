import { expect, test } from "vitest";

import {
  botConversationSummarySchema,
  botTurnWaitLine,
  waitingMessageId,
  type BotConversationItem,
  type BotConversationSummary,
} from "../contract.ts";

const side: BotConversationSummary = {
  id: "side_refunds",
  scope: "side",
  title: "Refunds",
  titleSource: "first_words",
  lastMessagePreview: "Write that down.",
  lastMessageSeq: 3,
  readSeq: 3,
  unread: false,
  lastActivityAt: 9,
  archivedAt: null,
};

const wait = (busyOwnerConversations: number, busyOutsideConversations: number) => ({
  turnId: "turn_1",
  busyOwnerConversations,
  busyOutsideConversations,
});

test("the line counts the conversations that hold the slots, and names those of other people", () => {
  // The sentence of design decision 0238.
  expect(botTurnWaitLine("Iris", wait(3, 0))).toBe(
    "Iris is busy in three other conversations. It answers here when one of them is done.",
  );
  expect(botTurnWaitLine("Iris", wait(0, 3))).toBe(
    "Iris is busy in three Outside conversations. It answers here when one of them is done.",
  );
  expect(botTurnWaitLine("Iris", wait(2, 1))).toBe(
    "Iris is busy in two other conversations and one Outside conversation. It answers here when one of them is done.",
  );
  expect(botTurnWaitLine("Ada", wait(1, 2))).toBe(
    "Ada is busy in one other conversation and two Outside conversations. It answers here when one of them is done.",
  );
  expect(botTurnWaitLine("Ada", wait(4, 0))).toBe(
    "Ada is busy in 4 other conversations. It answers here when one of them is done.",
  );
});

test("only a Side conversation waits for a slot, and for at least one turn", () => {
  const parse = (summary: unknown) => botConversationSummarySchema.safeParse(summary).success;
  expect(parse(side)).toBe(true);
  expect(parse({ ...side, waitingTurn: wait(2, 1) })).toBe(true);
  expect(parse({ ...side, waitingTurn: wait(0, 0) })).toBe(false);
  expect(parse({ ...side, waitingTurn: { ...wait(3, 0), turnId: "" } })).toBe(false);
  const main = { ...side, id: "bot_1", scope: "main", title: "", titleSource: null };
  expect(parse(main)).toBe(true);
  expect(parse({ ...main, waitingTurn: wait(3, 0) })).toBe(false);
});

const message = (id: string, turnId: string): BotConversationItem => ({
  kind: "user_message",
  id,
  botId: "bot_1",
  conversationId: "side_1",
  seq: Number(id.at(-1)),
  turnId,
  text: "Write that down.",
  source: { kind: "trusted_device" },
  createdAt: 1,
});

const waiting = { turnId: "turn_2", busyOwnerConversations: 3, busyOutsideConversations: 0 };

test("the line stands under the newest message of the turn that waits, until that turn runs", () => {
  const items = [
    message("item_1", "turn_1"),
    message("item_2", "turn_2"),
    message("item_3", "turn_2"),
  ];
  expect(waitingMessageId(items, null, waiting)).toBe("item_3");
  expect(waitingMessageId(items, null, undefined)).toBeUndefined();
  // Nothing of that turn is shown here, so there is no message to stand under.
  expect(waitingMessageId(items.slice(0, 1), null, waiting)).toBeUndefined();
  // The stream says that the turn runs before the list drops the wait.
  const running = { conversationId: "side_1", turnId: "turn_2", startedAt: 2, parts: [] };
  expect(waitingMessageId(items, running, waiting)).toBeUndefined();
});

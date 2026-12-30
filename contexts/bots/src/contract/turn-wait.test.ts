import { expect, test } from "vitest";

import {
  botConversationSummarySchema,
  botTurnWaitLine,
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

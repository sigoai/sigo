import { expect, test } from "vitest";

import { botConversationSummarySchema, type BotConversationSummary } from "../contract.ts";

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

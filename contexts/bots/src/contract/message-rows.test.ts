import { expect, test } from "vitest";

import type { BotConversationItem } from "./conversation-schemas.ts";
import type { BotDecisionCardView } from "./decision-card-schemas.ts";
import { routineCards, timelineItems } from "./message-rows.ts";

const base = { botId: "iris", conversationId: "main", createdAt: 1 };
const said = (
  seq: number,
  kind: "user_message" | "canceled_message",
  more: object = {},
): BotConversationItem => ({
  ...base,
  kind,
  id: `item_${seq}`,
  seq,
  turnId: "turn_1",
  text: "Hello",
  source: { kind: "trusted_device" },
  ...more,
});
const cardItem = (seq: number, cardId: string): BotConversationItem => ({
  ...base,
  kind: "decision_card",
  id: `item_${seq}`,
  seq,
  turnId: "turn_1",
  cardId,
});
const card = (id: string, more: object): BotDecisionCardView =>
  ({
    ...base,
    id,
    kind: "question",
    status: "pending",
    version: 1,
    updatedAt: 1,
    payload: { title: "Which?", prompt: "Which?", options: [] },
    ...more,
  }) as BotDecisionCardView;

const open = card("open", {});
const answered = card("answered", { status: "answered" });
const unanswered = card("unanswered", {
  kind: "error",
  payload: { title: "No answer", cause: "model", summary: "It stopped.", retryItemId: "item_1" },
});
const cards = [open, answered, unanswered];
const isCanceled = (key: string) => key === "item_3";
const items = [
  said(1, "user_message"),
  said(2, "canceled_message"),
  said(3, "canceled_message"),
  said(4, "user_message", { steered: true }),
  cardItem(5, "open"),
  cardItem(6, "answered"),
  cardItem(7, "unanswered"),
  cardItem(8, "gone"),
];
const shown = (options: Parameters<typeof timelineItems>[1]) =>
  timelineItems(items, options).map(({ seq }) => seq);

test("what waits, what a message tells and what was canceled earlier has no row", () => {
  expect(shown({ cards, isCanceled })).toEqual([1, 3, 4, 6]);
});

test("a Routine shows what it asks in the text, and not its instructions", () => {
  const shownCards = routineCards(cards, items, "turn_1");
  // The card stands for the instructions, which got no answer and have no row.
  expect(shownCards).toEqual(cards);
  expect(shown({ cards: shownCards, isCanceled, routineTurn: "turn_1" })).toEqual([4, 5, 6, 7]);
});

test("a message in the conversation of a Routine says itself that it got no answer", () => {
  expect(routineCards(cards, items, "another_turn")).toEqual([open, answered]);
});

import { expect, test } from "vitest";

import { newBotCard } from "../proposal-fixtures.ts";
import { sideConversation } from "../testing/bot-computer.ts";
import {
  cardsOfConversation,
  conversationOfCard,
  conversationOfTask,
  messagesWithoutRoom,
} from "./conversation-cards.ts";
import type { BotDecisionCardView } from "./decision-card-schemas.ts";

const places = {
  bot: { ownerConversationId: "main" },
  conversationList: [
    { ...sideConversation("main"), scope: "main" as const, title: "", titleSource: null },
    sideConversation("side_refunds"),
  ],
  outsideConversations: [{ id: "outside_shop" }],
};

test.each([
  ["Main", "main", "main"],
  ["a Side conversation", "side_refunds", "side_refunds"],
  ["an Outside conversation", "outside_shop", "main"],
  ["a Routine conversation", "routine_morning", undefined],
])("a card of %s is asked where its owner answers it", (_from, conversationId, asked) => {
  expect(conversationOfCard({ conversationId }, places)).toBe(asked);
});

const cardIn = (conversationId: string) => ({
  ...newBotCard,
  id: `card_${conversationId}`,
  conversationId,
});

test("each conversation has its own cards, and an unknown one has none", () => {
  const view = {
    ...places,
    decisionCards: ["main", "side_refunds", "outside_shop", "routine_morning"].map(cardIn),
  };
  const ids = (id: string | undefined) => cardsOfConversation(id, view).map((card) => card.id);
  expect(ids("main")).toEqual(["card_main", "card_outside_shop"]);
  expect(ids("side_refunds")).toEqual(["card_side_refunds"]);
  expect(ids("side_gone")).toEqual([]);
  expect(ids(undefined)).toEqual([]);
});

test("a card of a Task conversation is asked in Main, which every list has", () => {
  const card = { conversationId: "conversation_task", inTaskConversation: true };
  expect(conversationOfCard(card, places)).toBe("main");
});

test("a Task is shown where the owner asked for it, while that conversation is in the list", () => {
  expect(conversationOfTask({ askedIn: "side_refunds" }, places)).toBe("side_refunds");
  expect(conversationOfTask({}, places)).toBe("main");
  expect(conversationOfTask({ askedIn: "side_gone" }, places)).toBe("main");
  const archived = { ...sideConversation("side_refunds"), archivedAt: 5 };
  const view = { ...places, conversationList: [archived] };
  expect(conversationOfTask({ askedIn: "side_refunds" }, view)).toBe("main");
});

const full = (id: string, createdAt: number) =>
  ({
    id,
    botId: "bot_1",
    conversationId: "bot_1",
    kind: "error",
    status: "pending",
    version: 1,
    payload: {
      title: "This conversation is full",
      summary: "No room.",
      cause: "context_full",
      retryItemId: `message_of_${id}`,
    },
    createdAt,
    updatedAt: createdAt,
  }) satisfies BotDecisionCardView;

test("the messages of this conversation that have no room wait, the newest last", () => {
  const said = ["older", "no_answer", "settled", "newer"].map(
    (id, seq) =>
      ({
        kind: "user_message",
        id: `message_of_${id}`,
        botId: "bot_1",
        conversationId: "bot_1",
        seq,
        turnId: id,
        text: "Hi",
        source: { kind: "trusted_device" },
        createdAt: seq,
      }) as const,
  );
  const noAnswer = full("no_answer", 3);
  expect(
    messagesWithoutRoom(said, [
      full("newer", 2),
      full("older", 1),
      full("elsewhere", 5),
      { ...full("settled", 4), status: "expired" },
      { ...noAnswer, payload: { ...noAnswer.payload, cause: "model" } },
    ]),
  ).toEqual(["message_of_older", "message_of_newer"]);
});

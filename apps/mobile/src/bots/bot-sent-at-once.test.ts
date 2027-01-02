import type { BotConversationItem } from "@sigo/bots/contract";
import { expect, it } from "vitest";

import { approvalCard, questionCard } from "../test/bot-chat.tsx";
import { withAnswerOnItsWay } from "./answer-on-its-way.ts";
import { withGoingMessage } from "./use-going-message.ts";

const said = (id: string, seq: number, text: string): BotConversationItem => ({
  kind: "user_message",
  id,
  seq,
  botId: "iris",
  conversationId: "iris",
  turnId: id,
  text,
  createdAt: seq * 1000,
  source: { kind: "trusted_device" },
});
const going = { id: "going:1", text: "Yes", after: 1, createdAt: 1_500, arrived: false };
const ids = (items: readonly BotConversationItem[]) => items.map(({ id }) => id);

it("adds a message that is on its way, and gives its row to the real one", () => {
  // The same words were said before; only what came after them is this message.
  const before = [said("m1", 1, "Yes")];
  expect(ids(withGoingMessage("iris", before, going))).toEqual(["m1", "going:1"]);
  const after = withGoingMessage("iris", [...before, said("m2", 2, "Yes")], going);
  expect(ids(after)).toEqual(["m1", "going:1"]);
  expect(after[1]).toMatchObject({ seq: 2, turnId: "m2" });
});

it("does not show a message twice when the computer wrote it in other words", () => {
  const items = [said("m1", 1, "Yes"), said("m2", 2, "Yes.")];
  expect(withGoingMessage("iris", items, { ...going, arrived: true })).toBe(items);
});

it("counts a question as answered from the press on, and nothing that starts or allows work", () => {
  const answer = { kind: "option", optionKey: "1", label: "Fix together" } as const;
  const cards = [questionCard("q"), approvalCard("g")];
  const sent = (cardId: string) =>
    withAnswerOnItsWay(cards, { cardId, answer, answeredBy: "iPhone" }).map(({ status }) => status);
  expect(sent("q")).toEqual(["answered", "pending"]);
  expect(sent("g")).toEqual(["pending", "pending"]);
});

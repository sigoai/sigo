import type { BotConversationItem } from "@sigo/bots/contract";
import { noOutgoing } from "@sigo/bots/testing";
import { expect, it } from "vitest";

import { approvalCard, questionCard } from "../test/bot-chat.tsx";
import { withAnswerOnItsWay, withReplyOnItsWay } from "./answer-on-its-way.ts";

const said = (seq: number, operationId: string): BotConversationItem => ({
  kind: "user_message",
  id: `m${seq}`,
  seq,
  botId: "iris",
  conversationId: "iris",
  turnId: `t${seq}`,
  operationId,
  text: "Yes",
  createdAt: seq * 1000,
  source: { kind: "trusted_device" },
});

it("shows words that answer a card as a message with the Bot, until the computer has them", () => {
  const reply = { operationId: "op", text: "Yes" };
  const shown = (items: readonly BotConversationItem[]) =>
    withReplyOnItsWay(noOutgoing, reply, { conversationId: "iris", items, now: 5000 });
  const [message, ...more] = shown([said(1, "before")]).messages;
  expect(message).toMatchObject({ operationId: "op", text: "Yes", afterSeq: 1 });
  expect(more).toEqual([]);
  expect(message && shown([said(1, "before")]).deliveryOf(message)).toEqual({ state: "delivered" });
  // It stands there once when the computer shows it before it has answered.
  expect(shown([said(1, "before"), said(2, "op")]).messages).toEqual([]);
});

it("counts a question as answered from the press on, and nothing that starts or allows work", () => {
  const answer = { kind: "option", optionKey: "1", label: "Fix together" } as const;
  const cards = [questionCard("q"), approvalCard("g")];
  const sent = (cardId: string) =>
    withAnswerOnItsWay(cards, { cardId, answer, answeredBy: "iPhone" }).map(({ status }) => status);
  expect(sent("q")).toEqual(["answered", "pending"]);
  expect(sent("g")).toEqual(["pending", "pending"]);
});

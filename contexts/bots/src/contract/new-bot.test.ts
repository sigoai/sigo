import { expect, test } from "vitest";

import {
  answerDecisionCardRequestSchema,
  botDecisionCardViewSchema,
  decisionCardLine,
} from "../contract.ts";

const card = {
  id: "card_1",
  botId: "bot_1",
  conversationId: "main_1",
  kind: "new_bot",
  version: 1,
  status: "pending",
  createdAt: 1,
  updatedAt: 1,
  payload: {
    title: "Create Nova?",
    botId: "bot_2",
    name: "Nova",
    avatar: { seed: 5, tone: 5 },
    computer: "MacBook Pro",
    summary: "Answers questions.",
    responsibility: "Explain changes.",
    outsideText: false,
    modelId: null,
    start: { kind: "on_message" },
    uses: [],
    skills: [],
  },
};

test("the card preserves the whole job and rejects simultaneous starts and Webhooks", () => {
  expect(botDecisionCardViewSchema.parse(card)).toEqual(card);
  for (const start of [
    { kind: "now", trigger: { kind: "schedule" } },
    { kind: "routine", label: "Whenever", trigger: { kind: "webhook" } },
  ]) {
    expect(
      botDecisionCardViewSchema.safeParse({ ...card, payload: { ...card.payload, start } }).success,
    ).toBe(false);
  }
});

test("only an explicit Create can carry a model choice", () => {
  const request = { botId: card.botId, cardId: card.id, expectedVersion: 1 };
  expect(
    answerDecisionCardRequestSchema.parse({
      ...request,
      answer: { decision: "create", modelId: "codex" },
    }).answer,
  ).toEqual({ decision: "create", modelId: "codex" });
  expect(
    answerDecisionCardRequestSchema.safeParse({
      ...request,
      answer: { decision: "not_now", modelId: "codex" },
    }).success,
  ).toBe(false);
});

test("a settled proposal shows the device and the start when it was answered here", () => {
  const settled = botDecisionCardViewSchema.parse({
    ...card,
    status: "answered",
    answer: { decision: "created", botId: "bot_2", modelId: null },
    answeredBy: "iPhone",
  });
  expect(decisionCardLine(settled, "1m", "This computer")).toEqual({
    result: "Created Nova",
    note: "on iPhone",
  });
  expect(decisionCardLine(settled, "1m", "iPhone")).toEqual({
    result: "Created Nova",
    note: "Starts when you message it",
  });
});

test("a replaced proposal leaves a line with no action", () => {
  const replaced = botDecisionCardViewSchema.parse({ ...card, status: "superseded" });
  expect(decisionCardLine(replaced, "1m", "This computer")).toEqual({
    result: "Changed the proposal of Nova",
    note: "",
  });
});

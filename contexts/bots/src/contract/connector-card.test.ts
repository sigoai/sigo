import { expect, test } from "vitest";

import { answerDecisionCardRequestSchema } from "../contract.ts";
import {
  botDecisionCardViewSchema,
  connectorCardText,
  formatDecisionResolvedLine,
} from "./decision-card-schemas.ts";

const RECONNECT = {
  id: "card_1",
  botId: "bot_1",
  status: "pending",
  version: 1,
  createdAt: 1,
  updatedAt: 1,
  kind: "connector",
  payload: {
    title: "Linear needs you to sign in again",
    ask: "reconnect",
    connectorId: "linear",
    service: "Linear",
    connectionId: "conn_1",
    account: "Payments",
  },
};

test("a connector card says what happened and what comes next", () => {
  const { payload } = botDecisionCardViewSchema.parse(RECONNECT);
  if (!("ask" in payload)) throw new Error("not a connector card");
  expect(connectorCardText(payload, "Iris", "MacBook Pro")).toBe(
    "The sign-in for Payments expired. Iris goes on by itself once you are back.",
  );
  const notion = {
    ...payload,
    service: "Notion",
    account: "Payments wiki",
    why: "to read the page you linked",
  };
  expect(connectorCardText({ ...notion, ask: "connect" }, "Iris", "MacBook Pro")).toBe(
    "Iris needs it to read the page you linked.",
  );
  expect(connectorCardText({ ...notion, ask: "turn_on" }, "Iris", "this computer")).toBe(
    "Iris needs it to read the page you linked. This computer is already signed in as Payments wiki.",
  );
});

test("a settled connector card is one line with its result first", () => {
  const settled = (answer: object, answeredBy?: string) =>
    formatDecisionResolvedLine(
      botDecisionCardViewSchema.parse({
        ...RECONNECT,
        status: "answered",
        answer,
        ...(answeredBy && { answeredBy }),
      }),
      "This computer",
    );
  expect(settled({ decision: "done" })).toEqual({
    text: "Signed in again · Linear needs you to sign in again",
    elsewhere: false,
  });
  expect(settled({ decision: "not_now" }, "iPhone")).toEqual({
    text: "Not now · Linear needs you to sign in again · Answered on iPhone",
    elsewhere: true,
  });
});

test("a client can only put a connector card off: the computer says when it is done", () => {
  const request = (decision: string) =>
    answerDecisionCardRequestSchema.safeParse({
      botId: "bot_1",
      cardId: "card_1",
      expectedVersion: 1,
      answer: { decision },
    }).success;
  expect(request("not_now")).toBe(true);
  expect(request("done")).toBe(false);
});

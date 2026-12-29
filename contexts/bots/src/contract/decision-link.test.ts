import { expect, test } from "vitest";

import { readConversationSearch, readDecisionLink, readDecisionSearch } from "./decision-link.ts";

test("reads the decision of an address beside its other parameters", () => {
  expect(readDecisionSearch("?decision=card_1")).toBe("card_1");
  expect(readDecisionSearch("?conversation=side_1&decision=card_1")).toBe("card_1");
  expect(readDecisionSearch("?decision=routine%3Artn_1%3Aturn_1&conversation=side_1")).toBe(
    "routine:rtn_1:turn_1",
  );
  // An ID stays the text that it is: a number or a JSON value is not read as one.
  expect(readDecisionSearch("?decision=123&conversation=new")).toBe("123");
  expect(readDecisionSearch("?decision=a+b")).toBe("a b");
});

test("reads no decision from an address that names none, two, or a broken one", () => {
  expect(readDecisionSearch("")).toBeUndefined();
  expect(readDecisionSearch("?conversation=side_1")).toBeUndefined();
  expect(readDecisionSearch("?mydecision=card_1")).toBeUndefined();
  expect(readDecisionSearch("?decision=")).toBeUndefined();
  expect(readDecisionSearch("?decision=card_1&decision=card_2")).toBeUndefined();
  expect(readDecisionSearch("?decision=%E0%A4%A")).toBeUndefined();
  expect(readDecisionSearch("?decision=" + "a".repeat(129))).toBeUndefined();
});

test("a link to a decision may name its conversation too", () => {
  const link =
    "https://sigo.example/computers/0b1c2d3e-0000-4000-8000-000000000001/bots/bot_123456abcdef";
  expect(readDecisionLink(link + "?conversation=side_1&decision=card_1")).toEqual({
    origin: "https://sigo.example",
    ref: { environmentId: "0b1c2d3e-0000-4000-8000-000000000001", botId: "bot_123456abcdef" },
    decision: "card_1",
  });
  expect(readDecisionLink(link + "?conversation=side_1")).toBeUndefined();
});

test("reads the conversation that an address names as the text it is", () => {
  expect(readConversationSearch("?conversation=side_1")).toBe("side_1");
  expect(readConversationSearch("?decision=card_1&conversation=side_1")).toBe("side_1");
  expect(readConversationSearch("?conversation=123")).toBe("123");
  expect(readConversationSearch("?conversation=new")).toBe("new");
  expect(readConversationSearch("?decision=card_1")).toBeUndefined();
  expect(readConversationSearch("?conversation=a&conversation=b")).toBeUndefined();
  expect(readConversationSearch("?conversation=" + "a".repeat(129))).toBeUndefined();
});

import { expect, test } from "vitest";

import {
  readBotPlace,
  readBotPlaceLink,
  readConversationSearch,
  readDecisionSearch,
} from "./decision-link.ts";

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

test("a link to a Bot names a card, a conversation or a Task, and a message in it", () => {
  const page =
    "https://sigo.example/computers/0b1c2d3e-0000-4000-8000-000000000001/bots/bot_123456abcdef";
  const ref = { environmentId: "0b1c2d3e-0000-4000-8000-000000000001", botId: "bot_123456abcdef" };
  const place = (search: string) => readBotPlaceLink(page + search)?.place;
  expect(readBotPlaceLink(page + "?message=12")).toEqual({
    origin: "https://sigo.example",
    ref,
    place: { message: 12 },
  });
  expect(place("?conversation=side_1&decision=card_1")).toEqual({
    conversation: "side_1",
    decision: "card_1",
  });
  expect(place("?message=12")).toEqual({ message: 12 });
  expect(place("?conversation=side_1&message=12")).toEqual({
    conversation: "side_1",
    message: 12,
  });
  expect(place("?task=task_1&message=12")).toEqual({ task: "task_1", message: 12 });
  expect(place("?decision=routine%3Artn_1%3Aturn_1&message=12")).toEqual({
    decision: "routine:rtn_1:turn_1",
    message: 12,
  });
  expect(place("")).toBeUndefined();
  expect(place("?other=1")).toBeUndefined();
  expect(readBotPlaceLink("https://sigo.example@evil.example/bots/x?message=1")).toBeUndefined();
});

test("a message that is no whole number is not read", () => {
  for (const message of ["0", "-1", "1.5", "1e3", "0x1", "01", " 1", "abc", "", "4294967296"])
    expect(readBotPlace(`?conversation=side_1&message=${encodeURIComponent(message)}`)).toEqual({
      conversation: "side_1",
    });
  expect(readBotPlace("?message=1&message=2")).toEqual({});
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

import { expect, test } from "vitest";

import type { BotConversationItem } from "./conversation-schemas.ts";
import type { BotDecisionCardView } from "./decision-card-schemas.ts";
import {
  isToldByMessage,
  messageDelivery,
  messageLook,
  outgoingDelivery,
  withOutgoing,
  type NotSentReason,
  type OutgoingMessage,
} from "./message-delivery.ts";

const at = { botId: "iris", conversationId: "main", createdAt: 1, turnId: "t1" } as const;
const asked = (seq: number, turnId = "t1") =>
  ({
    ...at,
    kind: "user_message",
    id: `ask-${seq}`,
    seq,
    turnId,
    text: "Hello",
    source: { kind: "trusted_device" },
  }) as const;
const reply = (seq: number, turnId = "t1"): BotConversationItem => ({
  ...at,
  kind: "assistant_message",
  id: `reply-${seq}`,
  seq,
  turnId,
  parts: [],
});
const failure = (more: object = {}, payload: object = {}) =>
  ({
    id: "card",
    botId: "iris",
    conversationId: "main",
    kind: "error",
    status: "pending",
    version: 1,
    createdAt: 2,
    payload: {
      title: "Codex stopped before answering",
      summary: "Codex exited with code 1 before its first reply.",
      cause: "model",
      retryItemId: "ask-1",
      ...payload,
    },
    ...more,
  }) as unknown as BotDecisionCardView;
const message = (progress: OutgoingMessage["progress"], afterSeq = 1): OutgoingMessage => ({
  operationId: "op",
  conversationId: "main",
  opensConversation: false,
  text: "Hello",
  attachments: [],
  afterSeq,
  progress,
});
const PLACE = { botName: "Iris", computerName: "the Cloud computer", online: true, late: false };
const notSent = (why: NotSentReason, online = true) =>
  messageLook(outgoingDelivery(message({ state: "not_sent", why })), { ...PLACE, online });

test("nothing is said of a message while all goes well", () => {
  const sending = outgoingDelivery(message({ state: "sending", since: 1 }));
  expect(messageLook(sending, PLACE)).toEqual({ filled: true });
  expect(messageLook({ state: "delivered" }, PLACE)).toEqual({ filled: true });
  expect(messageLook({ state: "answered" }, PLACE)).toEqual({ filled: true });
});

test("a message that the computer does not answer waits for it, and promises no more", () => {
  const sending = outgoingDelivery(message({ state: "sending", since: 1 }));
  expect(messageLook(sending, { ...PLACE, late: true, computerName: "Mac mini" })).toEqual({
    filled: false,
    line: { text: "Waits for Mac mini.", actions: [] },
  });
});

test("a message that may have arrived can only go again as the same one", () => {
  expect(notSent("no_reply")).toEqual({
    filled: false,
    line: {
      problem: "Not sent.",
      text: "The Cloud computer did not reply.",
      actions: ["try_again"],
    },
  });
  expect(notSent("not_arrived").line?.actions).toEqual(["try_again", "edit", "cancel"]);
  expect(notSent("not_arrived", false).line?.actions).toEqual(["edit", "cancel"]);
});

test("a refusal says why, and offers another try only where one can help", () => {
  expect(notSent("bot_paused").line).toEqual({
    problem: "Not sent.",
    text: "Iris is paused.",
    actions: ["try_again", "edit", "cancel"],
  });
  expect(notSent("files_gone").line?.actions).toEqual(["edit", "cancel"]);
  expect(notSent("conversation_gone").line?.actions).toEqual(["edit", "cancel"]);
});

test("a message is delivered until the reply to it is there", () => {
  const first = asked(1);
  expect(messageDelivery(first, [first], []).state).toBe("delivered");
  expect(messageDelivery(first, [first, reply(2, "other")], []).state).toBe("delivered");
  expect(messageDelivery(first, [first, reply(2)], []).state).toBe("answered");
});

test("a turn without an answer is told under its message, until it is tried again", () => {
  const first = asked(1);
  const delivery = messageDelivery(first, [first], [failure()]);
  expect(messageLook(delivery, PLACE)).toEqual({
    filled: true,
    line: {
      problem: "No answer.",
      text: "Codex exited with code 1 before its first reply.",
      actions: ["try_again", "use_another_model"],
    },
  });
  // While a later message is answered, the model is not asked about this one as well.
  expect(messageLook(delivery, { ...PLACE, answering: true }).line?.actions).toEqual([
    "use_another_model",
  ]);
  expect(messageDelivery(asked(3), [first], [failure()]).state).toBe("delivered");
  const again = failure({ status: "answered", answer: { decision: "retry" } });
  expect(messageDelivery(first, [first], [again]).state).toBe("delivered");

  expect(isToldByMessage(failure())).toBe(true);
  expect(isToldByMessage(again)).toBe(true);
  // A restart can have cut off work that was half done, and a Task has no message.
  expect(isToldByMessage(failure({}, { cause: "interrupted" }))).toBe(false);
  expect(isToldByMessage(failure({}, { retryItemId: undefined }))).toBe(false);
});

test("a message that did not go stays where it was written", () => {
  const rows = [asked(1), { kind: "report" as const }, asked(3)];
  const placed = withOutgoing(rows, [
    message({ state: "not_sent", why: "refused" }, 1),
    { ...message({ state: "sending", since: 1 }, 3), operationId: "last" },
  ]);
  expect(placed.map((row) => ("id" in row ? row.id : row.kind))).toEqual([
    "ask-1",
    "report",
    "op",
    "ask-3",
    "last",
  ]);
});

test("a message that has no room is not with the Bot, and only the newest says what it waits for", () => {
  const items = [asked(1), asked(2, "t2")];
  const full = (seq: number) =>
    failure({ id: `full-${seq}` }, { cause: "context_full", retryItemId: `ask-${seq}` });
  const look = (seq: 1 | 2) =>
    messageLook(messageDelivery(asked(seq), items, [full(2), full(1)]), PLACE);
  expect(look(1)).toEqual({ filled: false });
  expect(look(2)).toEqual({
    filled: false,
    line: { text: "Waits until there is room", actions: [] },
  });
  // The card at the bottom has what can be done about it.
  expect(isToldByMessage(full(1))).toBe(false);
});

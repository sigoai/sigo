import { expect, test } from "vitest";

import type { BotReplyPart } from "./bot-summary-schemas.ts";
import type { BotConversationItem } from "./conversation-schemas.ts";
import type { BotDecisionCardView } from "./decision-card-schemas.ts";
import { isToldByMessage, messageDelivery } from "./message-delivery.ts";
import { isLiveReplyKept, isStoppedReply, withdrawnCard, withdrawnText } from "./reply-view.ts";

const common = { botId: "iris", conversationId: "iris", createdAt: 1 };
const ask = {
  ...common,
  kind: "user_message",
  id: "ask",
  seq: 1,
  turnId: "t1",
  text: "Write the notes",
  source: { kind: "trusted_device", deviceId: "d", deviceLabel: "Mac" },
} as unknown as Extract<BotConversationItem, { readonly kind: "user_message" }>;
const reply = (kind: "text" | "withdrawn", text: string, seq = 2) =>
  ({
    ...common,
    kind: "assistant_message",
    id: `reply-${seq}`,
    seq,
    turnId: "t1",
    parts: [{ kind, id: "reply", text }],
  }) as const;
const card = {
  ...common,
  kind: "error",
  id: "card",
  status: "pending",
  version: 1,
  updatedAt: 1,
  payload: {
    title: "Claude Code stopped before answering",
    summary: "The agent used a tool outside this turn.",
    cause: "model",
    turnId: "t1",
    retryItemId: "ask",
  },
} as const satisfies BotDecisionCardView;
const turn = (text: string) => ({
  conversationId: "iris",
  turnId: "t1",
  startedAt: 1,
  parts: [
    { kind: "status", id: "status", status: "writing" },
    { kind: "text", id: "reply", text },
  ] satisfies BotReplyPart[],
});

test("a withdrawn answer says itself that it does not count, and offers the other try", () => {
  const withdrawn = reply("withdrawn", "I posted it.");
  expect(withdrawnText(withdrawn)).toBe("I posted it.");
  expect(withdrawnCard(withdrawn, [card])).toBe(card);
  expect(withdrawnCard(withdrawn, [{ ...card, status: "answered" }])).toBeUndefined();
  // Neither the message above nor a card says it a second time.
  expect(messageDelivery(ask, [ask, withdrawn], [card])).toEqual({ state: "delivered" });
  expect(isToldByMessage(card)).toBe(true);
  // An answer that was cut off is a failure of the message.
  expect(messageDelivery(ask, [ask, reply("text", "Half")], [card])).toMatchObject({
    state: "failed",
  });
});

test("an answer is shown once, and a turn that goes on after one shows the next", () => {
  const kept = reply("text", "I will post it.");
  expect(isLiveReplyKept([ask], turn("I will post it."))).toBe(false);
  expect(isLiveReplyKept([ask, kept], turn("I will post it.\n"))).toBe(true);
  // Also when it goes on after a limit, and has written nothing yet.
  expect(isLiveReplyKept([ask, kept], turn(""))).toBe(false);
  expect(isLiveReplyKept([ask, kept], turn("It is posted."))).toBe(false);
  expect(isLiveReplyKept([ask, reply("withdrawn", "I did it.")], turn("I did it."))).toBe(true);
});

test("Stopped belongs to the answer right before it", () => {
  const stopped = {
    ...common,
    kind: "system_notice",
    id: "stop",
    seq: 3,
    code: "stopped",
    text: "Stopped",
  } as const;
  expect(isStoppedReply(reply("text", "Once"), stopped)).toBe(true);
  expect(isStoppedReply(ask, stopped)).toBe(false);
  expect(isStoppedReply(reply("text", "Once"), { ...stopped, seq: 9 })).toBe(false);
});

import { BotsService } from "@sigo/daemon-protocol";
import { serveTestRpc } from "@sigo/daemon-protocol/testing";
import { expect, test } from "vitest";

import {
  limitBeforeItWaits,
  waitReasonWords,
  type BotConversationItem,
  type WaitReason,
} from "../contract.ts";
import { createBotConversationStore } from "./bot-conversation.client.ts";
import { getBotConversation } from "./bots-rpc.ts";
import { changeWaitingMessages } from "./message-waits-rpc.ts";

const BOT = "bot_iris";

function said(text: string, changedAt?: number): Extract<BotConversationItem, { text: string }> {
  return {
    kind: "user_message",
    id: "item_1",
    botId: BOT,
    conversationId: BOT,
    seq: 1,
    turnId: "turn_1",
    text,
    source: { kind: "trusted_device" },
    createdAt: 1,
    ...(changedAt !== undefined && { changedAt }),
  };
}

const proto = {
  turnId: "turn_1",
  reason: "limit",
  codingPlan: "codex",
  providerName: "",
  resetsAt: 1_760_000_000_000,
  asks: false,
  since: 5,
  messages: [{ itemId: "item_1", canEdit: true, canCancel: true }],
};

const waits = [
  {
    turnId: "turn_1",
    reason: { kind: "limit", codingPlan: "codex", resetsAt: 1_760_000_000_000 },
    asks: false,
    since: 5,
    messages: [{ id: "item_1", canEdit: true, canCancel: true }],
  },
] as const;

test("a conversation says what its messages wait for, and a change goes to all of them or none", async () => {
  const asked: unknown[] = [];
  const rpc = await serveTestRpc((server) => {
    server.handleUnary(BotsService.method.getBotConversation, async () => ({ waits: [proto] }));
    server.handleUnary(BotsService.method.changeWaitingMessages, async (request) => {
      asked.push([request.itemIds, request.change]);
      return { applied: request.change.case === "edit", waits: [{ ...proto, reason: "paused" }] };
    });
  });
  const read = await getBotConversation(rpc, BOT, BOT);
  expect(read.waits).toEqual(waits);

  const target = { botId: BOT, conversationId: BOT };
  const edited = await changeWaitingMessages(rpc, target, {
    kind: "edit",
    itemIds: ["item_1"],
    text: "Better",
  });
  expect(edited).toMatchObject({ applied: true, waits: [{ reason: { kind: "paused" } }] });
  const canceled = await changeWaitingMessages(rpc, target, {
    kind: "cancel",
    itemIds: ["item_1", "item_2"],
  });
  expect(canceled.applied).toBe(false);
  expect(asked).toMatchObject([
    [["item_1"], { case: "edit", value: { text: "Better" } }],
    [["item_1", "item_2"], { case: "cancel" }],
  ]);
});

test("the stream says what waits, and a read replaces only what the owner changed since", () => {
  const conversation = createBotConversationStore(BOT);
  const content = () => conversation.store.getState().live.conversations[BOT];
  conversation.load(BOT, [said("First words")]);
  expect(content()?.waits).toBeUndefined();
  conversation.apply({
    kind: "message_waits_updated",
    revision: 1,
    botId: BOT,
    conversationId: BOT,
    waits,
  });
  expect(content()?.waits).toEqual(waits);

  conversation.load(BOT, [said("Better words", 20)]);
  expect(content()?.items).toMatchObject([{ text: "Better words" }]);
  // This read began before the change.
  conversation.load(BOT, [said("First words")]);
  expect(content()?.items).toMatchObject([{ text: "Better words" }]);
});

test("the words name what messages wait for, and the time when it is known", () => {
  const now = new Date(2027, 0, 5, 9, 0).getTime();
  const at = (day: number, hour: number, minute = 0) =>
    new Date(2027, 0, day, hour, minute).getTime();
  const words = (reason: WaitReason) => waitReasonWords(reason, "Iris", now);
  const limit = (resetsAt: number) => words({ kind: "limit", codingPlan: "codex", resetsAt });
  expect(limit(at(5, 14, 30))).toBe("Waits for your Codex plan, back at 14:30");
  expect(limit(at(7, 9))).toBe("Waits for your Codex plan, back on Thursday at 9:00");
  expect(limit(at(20, 9))).toBe("Waits for your Codex plan, back on Jan 20 at 9:00");
  expect(words({ kind: "limit", codingPlan: "codex" })).toBe("Waits for your Codex plan");
  expect(words({ kind: "sign_in", codingPlan: "codex" })).toBe("Waits until you sign in to Codex");
  expect(words({ kind: "key_rejected" })).toBe("Waits until Iris has a model");
  expect(words({ kind: "paused" })).toBe("Waits until you resume Iris");
  expect(words({ kind: "its_turn" })).toBe("Waits for its turn");

  const before = (resetsAt: number | null) =>
    limitBeforeItWaits(
      {
        state: "limit_reached",
        codingPlan: "codex",
        fix: { kind: "wait_for_reset", resetsAt },
        checkedAt: null,
      },
      now,
    );
  expect(before(at(5, 14, 30))).toBe(
    "Your Codex plan is used up until 14:30. What you send waits.",
  );
  expect(before(null)).toBe("Your Codex plan is used up. What you send waits.");
});

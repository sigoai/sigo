import { BotsService } from "@sigo/daemon-protocol";
import { serveTestRpc } from "@sigo/daemon-protocol/testing";
import { expect, test } from "vitest";

import { waitOfMessage, waitReasonWords, type BotConversationItem } from "../contract.ts";
import { createBotConversationStore } from "./bot-conversation.client.ts";
import { getBotConversation } from "./bots-rpc.ts";
import { changeWaitingMessages } from "./waiting-messages-rpc.ts";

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
  messages: [{ itemId: "item_1", canEdit: true }],
};

const waits = [
  {
    turnId: "turn_1",
    reason: { kind: "limit", codingPlan: "codex", resetsAt: 1_760_000_000_000 },
    asks: false,
    since: 5,
    messages: [{ id: "item_1", canEdit: true }],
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
  expect(waitOfMessage(read.waits, "item_1")).toEqual(waits[0]);
  expect(waitOfMessage(read.waits, "item_2")).toBeUndefined();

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

test("the line names what a message waits for", () => {
  const words = (reason: Parameters<typeof waitReasonWords>[0], back = "14:30") =>
    waitReasonWords(reason, {
      botName: "Iris",
      planName: () => "Codex",
      backAt: () => back,
    });
  const limit = { kind: "limit", codingPlan: "codex", resetsAt: 1 } as const;
  expect(words(limit)).toBe("Waits for your Codex plan, back at 14:30");
  expect(words(limit, "on Thursday at 9:00")).toBe(
    "Waits for your Codex plan, back on Thursday at 9:00",
  );
  expect(words({ kind: "limit", codingPlan: "codex" })).toBe("Waits for your Codex plan");
  expect(words({ kind: "sign_in", codingPlan: "codex" })).toBe("Waits until you sign in to Codex");
  expect(words({ kind: "key_rejected" })).toBe("Waits until Iris has a model");
  expect(words({ kind: "paused" })).toBe("Waits until you resume Iris");
});

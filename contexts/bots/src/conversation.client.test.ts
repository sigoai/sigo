import { createFakeRpcClient } from "@sigo/daemon-protocol/testing";
import { expect, test, vi } from "vitest";

import { createBotConversationStore, runBotStream } from "./client.ts";

const botId = "bot_abc";
const item = (seq: number) => ({
  id: `item_${seq}`,
  seq,
  botId,
  turnId: "turn_1",
  kind: "user_message" as const,
  text: `Message ${seq}`,
  createdAt: seq,
});

test("merges repeated conversation sequence numbers and projects the active turn", () => {
  const conversation = createBotConversationStore(botId);
  for (const seq of [3, 1, 3]) {
    conversation.apply({ kind: "conversation_item", botId, revision: seq, item: item(seq) });
  }
  conversation.apply({
    kind: "part_started",
    botId,
    revision: 4,
    turnId: "turn_1",
    startedAt: 4,
    part: { kind: "text", id: "reply", text: "Working" },
  });
  expect(conversation.getState().view.items.map(({ seq }) => seq)).toEqual([1, 3]);
  expect(conversation.getState().view.activeTurn?.parts).toEqual([
    { kind: "text", id: "reply", text: "Working" },
  ]);
});

test("resubscribes at exponential delays after disconnect and stops on abort", async () => {
  vi.useFakeTimers();
  const controller = new AbortController();
  const openStream = vi.fn((): Iterable<unknown> => {
    throw new Error("Runtime unavailable");
  });
  const rpc = createFakeRpcClient(() => ({}), openStream);
  const disconnected = vi.fn();
  try {
    const complete = runBotStream(rpc, {
      signal: controller.signal,
      onEvent: () => undefined,
      onDisconnect: disconnected,
    });
    await vi.advanceTimersByTimeAsync(999);
    expect(openStream).toHaveBeenCalledTimes(1);
    await vi.advanceTimersByTimeAsync(1);
    expect(openStream).toHaveBeenCalledTimes(2);
    await vi.advanceTimersByTimeAsync(1_999);
    expect(openStream).toHaveBeenCalledTimes(2);
    await vi.advanceTimersByTimeAsync(1);
    expect(openStream).toHaveBeenCalledTimes(3);

    controller.abort();
    await complete;
    await vi.advanceTimersByTimeAsync(15_000);
    expect(disconnected).toHaveBeenCalledTimes(3);
    expect(openStream).toHaveBeenCalledTimes(3);
  } finally {
    controller.abort();
    vi.useRealTimers();
  }
});

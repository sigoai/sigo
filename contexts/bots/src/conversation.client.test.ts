import { DaemonRpcError, DOMAIN_CODES, StatusCode } from "@sigo/daemon-protocol";
import { createFakeRpcClient } from "@sigo/daemon-protocol/testing";
import { expect, test, vi } from "vitest";

import {
  botConversationContent,
  botTurnConversation,
  createBotConversationStore,
  runBotStream,
  streamBots,
} from "./client.ts";
import {
  BOT_CONVERSATION_PROTOCOL_VERSION,
  type BotStreamEvent,
  type BotSummary,
} from "./contract.ts";

const botId = "bot_abc";
const mainId = "main_abc";
const bot: BotSummary = {
  id: botId,
  ownerConversationId: mainId,
  ownerConversationScope: "main",
  environmentId: "env",
  name: "Nova",
  preset: "blank",
  avatar: { seed: 1, tone: 1 },
  responsibility: "",
  runtime: "local",
  agentDriver: "claude-code",
  status: "idle",
  createdAt: 1,
  updatedAt: 2,
  lastActivityAt: 2,
  lastMessagePreview: "Finished offline",
  lastMessageSeq: 1,
  readSeq: 0,
  unread: true,
  needsYouCount: 0,
  inProgressCount: 0,
  pausedAt: null,
  soulUpdatedAt: 1,
  soulUpdatedBy: "user",
  memoryUpdatedAt: 1,
  memoryUpdatedBy: "user",
  memoryNoteCount: 0,
  autonomyLevel: "answer_for_me",
  guardrails: [],
};

function withSnapshot() {
  const conversation = createBotConversationStore(botId);
  conversation.apply({ kind: "snapshot", revision: 0, environmentId: "env", bots: [bot] });
  return conversation;
}

const main = { botId, conversationId: mainId };

const item = (seq: number) => ({
  id: `item_${seq}`,
  seq,
  botId,
  conversationId: mainId,
  turnId: "turn_1",
  kind: "user_message" as const,
  source: { kind: "trusted_device" as const },
  text: `Message ${seq}`,
  createdAt: seq,
});

test("merges repeated conversation sequence numbers and projects the active turn", () => {
  const conversation = withSnapshot();
  for (const seq of [3, 1, 3]) {
    conversation.apply({
      kind: "conversation_item",
      botId,
      conversationId: mainId,
      revision: seq,
      item: item(seq),
    });
  }
  conversation.apply({
    kind: "part_started",
    botId,
    conversationId: mainId,
    revision: 4,
    turnId: "turn_1",
    startedAt: 4,
    part: { kind: "text", id: "reply", text: "Working" },
  });
  expect(conversation.getState().view.items[0]?.text).toBe("Message 1");
  expect(conversation.getState().view.items.map(({ seq }) => seq)).toEqual([1, 3]);
  expect(conversation.getState().view.activeTurn?.parts).toEqual([
    { kind: "text", id: "reply", text: "Working" },
  ]);
});

test("a message that waited moves below the answer, also when only a read tells of it", () => {
  const answer = {
    ...main,
    id: "answer",
    seq: 3,
    turnId: "turn_1",
    kind: "assistant_message" as const,
    parts: [],
    createdAt: 9,
  };
  const waited = { ...item(2), turnId: "turn_2", waits: true };
  const { waits: _waits, ...started } = { ...waited, seq: 4 };
  const ids = (conversation: ReturnType<typeof withSnapshot>) =>
    conversation.getState().view.items.map(({ id }) => id);
  const told = withSnapshot();
  for (const [revision, each] of [item(1), waited, answer, started].entries())
    told.apply({ kind: "conversation_item", ...main, revision, item: each });
  expect(ids(told)).toEqual(["item_1", "answer", "item_2"]);

  const away = withSnapshot();
  for (const [revision, each] of [item(1), waited].entries())
    away.apply({ kind: "conversation_item", ...main, revision, item: each });
  away.load(mainId, [item(1), answer, started]);
  expect(ids(away)).toEqual(["item_1", "answer", "item_2"]);
  // An older read does not take it back.
  away.load(mainId, [item(1), waited]);
  expect(ids(away)).toEqual(["item_1", "answer", "item_2"]);
});

test("Seen goes with the next word", () => {
  const conversation = withSnapshot();
  const reply = { ...main, turnId: "turn_1" };
  startReply(conversation, "I look.");
  const seen = { kind: "seen" as const, id: "seen", messageIds: ["item_2"] };
  conversation.apply({ kind: "part_completed", ...reply, revision: 2, part: seen });
  expect(conversation.getState().view.activeTurn?.parts).toContainEqual(seen);
  conversation.apply({
    kind: "part_delta",
    ...reply,
    revision: 3,
    partId: "reply",
    offset: 7,
    delta: " Done.",
  });
  expect(conversation.getState().view.activeTurn?.parts).toEqual([
    { kind: "text", id: "reply", text: "I look. Done." },
  ]);
});

test("keeps the events of two conversations apart, each under its own ID", () => {
  const conversation = withSnapshot();
  const routine = { botId, conversationId: "routine_abc" };
  const held = (id: string) => botConversationContent(conversation.store.getState().live, id);
  const texts = (id: string) => held(id).items.map(({ text }) => text);

  // The same sequence numbers and the same part ID in both: neither replaces the other.
  conversation.apply({ kind: "conversation_item", ...main, revision: 1, item: item(1) });
  conversation.apply({
    kind: "conversation_item",
    ...routine,
    revision: 2,
    item: { ...item(1), ...routine, id: "routine_item_1", turnId: "turn_2", text: "Run it" },
  });
  conversation.apply({
    kind: "part_started",
    ...main,
    revision: 3,
    turnId: "turn_1",
    startedAt: 3,
    part: { kind: "text", id: "reply", text: "Main" },
  });
  conversation.apply({
    kind: "part_started",
    ...routine,
    revision: 4,
    turnId: "turn_2",
    startedAt: 4,
    part: { kind: "text", id: "reply", text: "Routine" },
  });
  conversation.apply({
    kind: "part_delta",
    ...routine,
    revision: 5,
    turnId: "turn_2",
    partId: "reply",
    offset: 7,
    delta: " report",
  });

  expect(texts(mainId)).toEqual(["Message 1"]);
  expect(texts(routine.conversationId)).toEqual(["Run it"]);
  expect(held(mainId).activeTurn).toMatchObject({
    conversationId: mainId,
    turnId: "turn_1",
    parts: [{ kind: "text", id: "reply", text: "Main" }],
  });
  expect(held(routine.conversationId).activeTurn).toMatchObject({
    conversationId: routine.conversationId,
    turnId: "turn_2",
    parts: [{ kind: "text", id: "reply", text: "Routine report" }],
  });
  expect(botTurnConversation(conversation.store.getState().live, "turn_2")).toBe(
    held(routine.conversationId),
  );
  // The page of the Bot shows the Main conversation.
  expect(conversation.getState().view.items.map(({ text }) => text)).toEqual(["Message 1"]);
  expect(conversation.getState().view.activeTurn?.turnId).toBe("turn_1");

  // The turn of one conversation ends. The other goes on as it was.
  const before = held(mainId);
  conversation.apply({
    kind: "turn_finished",
    ...routine,
    revision: 6,
    turnId: "turn_2",
    status: "completed",
    bot,
  });
  expect(held(routine.conversationId).activeTurn).toBeNull();
  expect(held(mainId)).toBe(before);
  expect(conversation.store.getState().replyBaselines.get("turn_1")?.get("reply")?.text).toBe(
    "Main",
  );
  expect(conversation.store.getState().replyBaselines.has("turn_2")).toBe(false);
});

test("a stream snapshot names the turn of every conversation and keeps the items already held", () => {
  const conversation = withSnapshot();
  conversation.apply({ kind: "conversation_item", ...main, revision: 1, item: item(1) });
  startReply(conversation, "Stale");
  const turn = (conversationId: string, turnId: string, text: string) => ({
    conversationId,
    turnId,
    startedAt: 1,
    parts: [{ kind: "text" as const, id: "reply", text }],
  });
  conversation.apply({
    kind: "snapshot",
    revision: 9,
    environmentId: "env",
    bots: [bot],
    conversation: {
      bot,
      outsideConversations: [],
      documents: [],
      decisionCards: [],
      activeTurns: [turn("routine_abc", "turn_2", "Routine"), turn("group_abc", "turn_3", "Group")],
      conversations: [],
    },
  });
  const { live, replyBaselines } = conversation.store.getState();
  expect(botConversationContent(live, mainId)).toEqual({ items: [item(1)], activeTurn: null });
  expect(botConversationContent(live, "routine_abc").activeTurn?.turnId).toBe("turn_2");
  expect(botConversationContent(live, "group_abc").activeTurn?.turnId).toBe("turn_3");
  expect([...replyBaselines.keys()]).toEqual(["turn_2", "turn_3"]);
  // A part event for a conversation changes the turn that the snapshot named for it.
  conversation.apply({
    kind: "part_delta",
    botId,
    conversationId: "group_abc",
    revision: 10,
    turnId: "turn_3",
    partId: "reply",
    offset: 5,
    delta: " chat",
  });
  expect(
    botConversationContent(conversation.store.getState().live, "group_abc").activeTurn?.parts,
  ).toEqual([{ kind: "text", id: "reply", text: "Group chat" }]);
  expect(
    botConversationContent(conversation.store.getState().live, "routine_abc").activeTurn?.parts,
  ).toEqual([{ kind: "text", id: "reply", text: "Routine" }]);
});

test("shows what a read brought together with what the stream added, in order", () => {
  const read = {
    source: "live" as const,
    conversation: { bot, outsideConversations: [], documents: [], decisionCards: [] },
    main: { items: [item(1), item(2)], activeTurn: null },
  };
  const conversation = createBotConversationStore(botId, () => read);
  conversation.apply({
    kind: "snapshot",
    revision: 3,
    environmentId: "env",
    bots: [bot],
    conversation: { ...read.conversation, activeTurns: [], conversations: [] },
  });
  conversation.apply({ kind: "conversation_item", ...main, revision: 4, item: item(3) });
  conversation.apply({ kind: "conversation_item", ...main, revision: 5, item: item(2) });
  expect(conversation.getState().view.items.map(({ seq }) => seq)).toEqual([1, 2, 3]);
  // Without the stream, the read is all there is to show.
  conversation.disconnect();
  expect(conversation.getState().view.items.map(({ seq }) => seq)).toEqual([1, 2]);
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

test("only a missing Bot ends the subscription", async () => {
  const openStream = vi.fn((): Iterable<unknown> => {
    throw new DaemonRpcError(StatusCode.NOT_FOUND, DOMAIN_CODES.BOT_NOT_FOUND, "gone");
  });
  const disconnected = vi.fn();
  await runBotStream(
    createFakeRpcClient(() => ({}), openStream),
    {
      botId,
      signal: new AbortController().signal,
      onEvent: () => undefined,
      onDisconnect: disconnected,
    },
  );
  expect(openStream).toHaveBeenCalledOnce();
  expect(disconnected).toHaveBeenCalledWith(expect.objectContaining({ kind: "not_found" }));
});

test("streamBots delivers typed events and fails closed on an unreadable one", async () => {
  const received: BotStreamEvent[] = [];
  const snapshot = {
    kind: "snapshot",
    protocolVersion: BOT_CONVERSATION_PROTOCOL_VERSION,
    revision: 0,
    environmentId: "env",
    bots: [],
  };
  const stream = (...events: unknown[]) =>
    createFakeRpcClient(
      () => ({}),
      () => events.map((event) => ({ eventJson: JSON.stringify(event) })),
    );
  await streamBots(stream(snapshot, { kind: "heartbeat", revision: 1, at: 1234 }), {
    onEvent: (event) => received.push(event),
  });
  expect(received).toEqual([
    { kind: "snapshot", revision: 0, environmentId: "env", bots: [] },
    { kind: "heartbeat", revision: 1, at: 1234 },
  ]);

  const onEvent = () => undefined;
  await expect(
    streamBots(stream({ kind: "heartbeat", revision: 1, at: 1234 }), { onEvent }),
  ).rejects.toMatchObject({ kind: "invalid_response" });
  await expect(
    streamBots(stream(snapshot, { kind: "heartbeat" }), { onEvent }),
  ).rejects.toMatchObject({ kind: "invalid_response" });
});

const startReply = (conversation: ReturnType<typeof createBotConversationStore>, text: string) =>
  conversation.apply({
    kind: "part_started",
    botId,
    conversationId: mainId,
    revision: 1,
    turnId: "turn_1",
    startedAt: 1,
    part: { kind: "text", id: "reply", text },
  });

test("appends deltas at UTF-16 offsets, restarts a retried reply, and rejects a gap", () => {
  const conversation = withSnapshot();
  const reply = { botId, conversationId: mainId, turnId: "turn_1", partId: "reply" };
  const parts = () => conversation.getState().view.activeTurn?.parts;
  startReply(conversation, "");
  conversation.apply({ kind: "part_delta", revision: 2, ...reply, offset: 0, delta: "A\u{1F600}" });
  conversation.apply({ kind: "part_delta", revision: 3, ...reply, offset: 3, delta: " draft" });
  expect(parts()).toEqual([{ kind: "text", id: "reply", text: "A\u{1F600} draft" }]);
  conversation.apply({ kind: "part_reset", revision: 4, ...reply });
  conversation.apply({ kind: "part_delta", revision: 5, ...reply, offset: 0, delta: "Answer" });
  expect(parts()).toEqual([{ kind: "text", id: "reply", text: "Answer" }]);
  // The stream runner reconnects on this error and receives a fresh snapshot.
  expect(() =>
    conversation.apply({ kind: "part_delta", revision: 6, ...reply, offset: 7, delta: "!" }),
  ).toThrow("does not match the active turn snapshot");
});

test("announces only an observed reply finished during a disconnect, once it is read", () => {
  const finished: BotStreamEvent = {
    kind: "snapshot",
    revision: 9,
    environmentId: "env",
    bots: [bot],
    conversation: {
      bot,
      outsideConversations: [],
      documents: [],
      decisionCards: [],
      activeTurns: [],
      conversations: [],
    },
  };
  const answer = {
    kind: "assistant_message" as const,
    id: "answer",
    botId,
    conversationId: mainId,
    seq: 1,
    turnId: "turn_1",
    parts: [{ kind: "text" as const, id: "reply", text: "Finished offline" }],
    createdAt: 2,
  };
  const observer = withSnapshot();
  const fresh = createBotConversationStore(botId);
  const completions: string[] = [];
  observer.store.subscribe((next, previous) => {
    const reply = next.completedReplies[mainId];
    if (reply && reply !== previous.completedReplies[mainId]) completions.push(reply.id);
  });
  startReply(observer, "Working");
  observer.disconnect();
  observer.apply(finished);
  // The snapshot holds no items. The reply is there once the conversation is read again.
  expect(completions).toEqual([]);
  observer.load(mainId, [answer]);
  observer.apply(finished);
  observer.load(mainId, [answer]);
  fresh.apply(finished);
  fresh.load(mainId, [answer]);
  expect(completions).toEqual(["answer"]);
  expect(fresh.store.getState().completedReplies).toEqual({});
});

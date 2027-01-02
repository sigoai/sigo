import { DaemonRpcError, DOMAIN_CODES, StatusCode } from "@sigo/daemon-protocol";
import { createFakeRpcClient, type FakeRpcCall } from "@sigo/daemon-protocol/testing";
import { createTestQueryClient } from "@sigo/state/testing";
import { QueryObserver, focusManager } from "@tanstack/react-query";
import { expect, test, vi } from "vitest";

import {
  BotConversationError,
  botConversationContent,
  createBotConversationStore,
  parseBotReadSnapshot,
  runBotStream,
  type BotSnapshotReaderPort,
  type BotConversationRead,
} from "../client.ts";
import {
  BOT_CONVERSATION_PROTOCOL_VERSION,
  mainConversationSummary,
  type BotDecisionCardView,
  type BotReadSnapshotPlaintext,
} from "../contract.ts";
import { addBotMessage, applyBotWrite } from "./bot-actions.ts";
import { asBotResponse } from "./bot-cache.ts";
import {
  botActions,
  BotCatalogLockedError,
  botCatalogQueryOptions,
  botDetailQueryOptions,
  botInboxQueryOptions,
  botQueryKeys,
  resetBotClientState,
} from "./index.ts";

const environmentId = "computer_a";
const environmentKey = "transfer:computer_a";
const botId = "bot_abc";
const pageRef = (pageId: string, fromSeq: number, toSeq: number) => ({
  pageId,
  fromSeq,
  toSeq,
  itemCount: 2,
  contentHash: "a".repeat(64),
});
const item = (seq: number) => ({
  id: `message_${seq}`,
  seq,
  botId,
  conversationId: botId,
  turnId: "turn_a",
  kind: "user_message" as const,
  source: { kind: "trusted_device" as const },
  text: `Message ${seq}`,
  createdAt: seq,
});

const card: BotDecisionCardView = {
  id: "card_q",
  botId,
  conversationId: botId,
  kind: "question",
  status: "pending",
  version: 1,
  payload: {
    answerableOn: "typing",
    title: "Choose",
    prompt: "Which option?",
    options: [{ key: "a", label: "A" }],
  },
  createdAt: 7,
  updatedAt: 7,
};

const settingCard: BotDecisionCardView = {
  id: "card_setup",
  botId,
  conversationId: botId,
  kind: "setting",
  status: "pending",
  version: 1,
  payload: {
    title: "Configure",
    prompt: "Use this repository?",
    settingKind: "repo",
    primaryLabel: "Confirm",
  },
  createdAt: 7,
  updatedAt: 7,
};

const snapshot: BotReadSnapshotPlaintext = {
  version: BOT_CONVERSATION_PROTOCOL_VERSION,
  environmentId,
  environmentName: "Workshop",
  updatedAt: 100,
  bot: {
    id: botId,
    ownerConversationId: botId,
    ownerConversationScope: "main" as const,
    environmentId,
    name: "Manager",
    preset: "blank",
    avatar: { seed: 1, tone: 1 },
    responsibility: "",
    runtime: "cloud",
    agentDriver: "codex",
    status: "quota_exhausted",
    createdAt: 1,
    updatedAt: 100,
    lastActivityAt: 100,
    lastMessagePreview: "Message 5",
    lastMessageSeq: 5,
    readSeq: 4,
    unread: true,
    needsYouCount: 1,
    inProgressCount: 0,
    pausedAt: null,
    soulUpdatedAt: 1,
    soulUpdatedBy: "user",
    memoryUpdatedAt: 1,
    memoryUpdatedBy: "user",
    memoryNoteCount: 0,
    autonomyLevel: "answer_for_me",
    guardrails: [],
  },
  sideConversations: [],
  routineConversations: [],
  outsideConversations: [],
  items: [item(4), item(5)],
  archivePages: [pageRef("old", 1, 2), pageRef("recent", 2, 4)],
  documents: [],
  decisionCards: [card],
};

/** The same Bot as `GetBot` returns it. */
const botReply = {
  protocolVersion: BOT_CONVERSATION_PROTOCOL_VERSION,
  bot: snapshot.bot,
  outsideConversations: [],
  decisionCardsJson: [JSON.stringify(card)],
};

/** Its Main conversation as `GetBotConversation` returns it. */
const mainReply = {
  items: snapshot.items.map((entry) => ({ ...entry, payloadJson: JSON.stringify(entry) })),
};
const main = { items: snapshot.items, activeTurn: null };

test.each(["auth_failed", "unexpected_tool", "invalid_key", "out_of_credit"])(
  "keeps a Bot readable live and offline after the model reports %s",
  async (failureCode) => {
    const error = {
      ...card,
      kind: "error",
      payload: { cause: "model", title: "Model stopped", summary: "No reply.", failureCode },
    };
    const target = targetForSnapshot();
    target.unary.mockResolvedValueOnce({ ...botReply, decisionCardsJson: [JSON.stringify(error)] });
    const options = botDetailQueryOptions(target, botId, false, () => true);
    await expect(createTestQueryClient().fetchQuery(options)).resolves.toMatchObject({
      source: "live",
      conversation: { decisionCards: [error] },
      main,
    });
    expect(parseBotReadSnapshot({ ...snapshot, decisionCards: [error] }).decisionCards).toEqual([
      error,
    ]);
  },
);

test("classifies an old response before parsing legacy reply fields", async () => {
  const queryClient = createTestQueryClient();
  const target = targetForSnapshot();
  const readConversation = vi.fn(target.snapshots.readConversation);
  const client = { ...target, snapshots: { ...target.snapshots, readConversation } };
  const legacy = {
    ...botReply,
    protocolVersion: 1,
    decisionCardsJson: [JSON.stringify({ ...card, kind: "legacy" })],
  };
  target.unary.mockResolvedValueOnce(legacy);
  const options = botDetailQueryOptions(client, botId, false, () => false);
  await expect(queryClient.fetchQuery(options)).rejects.toMatchObject({
    kind: "unsupported_version",
  });
  expect(readConversation).not.toHaveBeenCalled();

  target.unary.mockResolvedValueOnce({
    ...legacy,
    protocolVersion: BOT_CONVERSATION_PROTOCOL_VERSION,
  });
  await expect(queryClient.fetchQuery(options)).rejects.toMatchObject({ kind: "invalid_response" });
  expect(readConversation).not.toHaveBeenCalled();

  // The content of the Main conversation is checked the same way.
  target.unary.mockResolvedValueOnce(botReply);
  target.conversation.mockResolvedValueOnce({
    items: [
      { ...item(1), payloadJson: JSON.stringify({ parts: "Old" }), kind: "assistant_message" },
    ],
  });
  await expect(queryClient.fetchQuery(options)).rejects.toMatchObject({ kind: "invalid_response" });
  expect(readConversation).not.toHaveBeenCalled();

  target.unary.mockRejectedValueOnce(
    new DaemonRpcError(StatusCode.NOT_FOUND, DOMAIN_CODES.BOT_NOT_FOUND, "Bot missing"),
  );
  await expect(queryClient.fetchQuery(options)).rejects.toMatchObject({ kind: "not_found" });
  expect(readConversation).not.toHaveBeenCalled();

  target.unary.mockRejectedValueOnce(new Error("Network disconnected"));
  await expect(queryClient.fetchQuery(options)).resolves.toMatchObject({ source: "snapshot" });
  expect(readConversation).toHaveBeenCalledOnce();
});

test("reads a pre-scope snapshot as Main and rejects unknown owner scopes", () => {
  const legacy = { ...snapshot.bot, ownerConversationScope: undefined };
  expect(parseBotReadSnapshot({ ...snapshot, bot: legacy }).bot.ownerConversationScope).toBe(
    "main",
  );
  expect(() =>
    parseBotReadSnapshot({ ...snapshot, bot: { ...legacy, ownerConversationScope: "unknown" } }),
  ).toThrow(BotConversationError);
});

test("keeps an Outside snapshot independent of the owner window", async () => {
  const outside = {
    id: "group_1",
    title: "Engineering",
    sourceLabel: "#eng",
    ended: false,
    working: false,
    compactedThroughSeq: 0,
    lastActivityAt: 20,
    items: [
      {
        ...item(4),
        conversationId: "group_1",
        turnId: "turn_outside",
        speaker: "Mei",
        text: "Outside",
      },
    ],
  };
  const raw = { ...snapshot, outsideConversations: [outside] };
  const parsed = parseBotReadSnapshot(raw);
  const target = targetForSnapshot();
  target.snapshots.readConversation = async () => parsed;
  const options = botDetailQueryOptions(target, botId, true, () => false);
  const queryClient = createTestQueryClient();
  const read = await queryClient.fetchQuery(options);
  const view = createBotConversationStore(botId, () => read).getState().view;
  expect(view.outsideConversations).toEqual([outside]);
  expect(view.items[0]?.text).toBe("Message 4");
  expect(() => parseBotReadSnapshot({ ...raw, items: outside.items })).toThrow(
    BotConversationError,
  );
  expect(() =>
    parseBotReadSnapshot({ ...raw, outsideConversations: [{ ...outside, items: snapshot.items }] }),
  ).toThrow(BotConversationError);
});

test("rejects old sealed conversation versions and reports an incompatible live stream at once", async () => {
  expect(() => parseBotReadSnapshot({ ...snapshot, version: 1 })).toThrow(BotConversationError);
  expect(parseBotReadSnapshot(snapshot)).toEqual(snapshot);
  const target = targetForSnapshot();
  target.stream.mockReturnValueOnce([
    { eventJson: JSON.stringify({ kind: "snapshot", bots: [] }) },
  ]);
  const onEvent = vi.fn();
  const controller = new AbortController();
  // An update of the computer can end this state, so without the abort the next try would follow.
  const onDisconnect = vi.fn(() => controller.abort());
  await runBotStream(target.rpc, {
    signal: controller.signal,
    onEvent,
    onDisconnect,
  });
  expect(target.stream).toHaveBeenCalledOnce();
  expect(onEvent).not.toHaveBeenCalled();
  expect(onDisconnect).toHaveBeenCalledWith(
    expect.objectContaining({ kind: "unsupported_version" }),
  );
});

function targetForSnapshot() {
  const unary = vi.fn<(call: FakeRpcCall) => Promise<unknown>>(async () => ({
    ok: false,
    reason: "conflict",
    cardJson: JSON.stringify({ ...card, version: 2 }),
  }));
  /** Answers `GetBotConversation`. Every other call goes to `unary`. */
  const conversation = vi.fn<(call: FakeRpcCall) => Promise<unknown>>(async () => mainReply);
  const stream = vi.fn<(call: FakeRpcCall) => Iterable<unknown>>(() => []);
  const rpc = createFakeRpcClient(
    (call) => (call.method === "GetBotConversation" ? conversation(call) : unary(call)),
    stream,
  );
  const snapshots: BotSnapshotReaderPort = {
    readPresence: async () => ({
      queuedCount: 2,
      quotaExhausted: true,
      plaintext: {
        version: 1,
        environmentId,
        environmentName: "Workshop",
        updatedAt: 100,
        bots: [snapshot.bot],
      },
    }),
    readConversation: async () => snapshot,
    readArchivePage: vi.fn(async (_botId: string, pageId: string) => {
      const old = pageId === "old";
      return {
        version: BOT_CONVERSATION_PROTOCOL_VERSION,
        environmentId,
        botId,
        pageId,
        fromSeq: old ? 1 : 2,
        toSeq: old ? 2 : 4,
        items: old ? [item(1), item(2)] : [item(2), item(3), item(4)],
      };
    }),
  };
  return {
    environmentId,
    environmentKey,
    name: "Computer",
    rpc,
    unary,
    conversation,
    stream,
    snapshots,
    avoidWake: true,
  };
}

test("a computer without a snapshot has no Bots, and a snapshot that does not open is not an empty list", async () => {
  const target = targetForSnapshot();
  const read = (readPresence: BotSnapshotReaderPort["readPresence"], avoidWake = true) =>
    createTestQueryClient().fetchQuery(
      botCatalogQueryOptions(
        { ...target, avoidWake, snapshots: { ...target.snapshots, readPresence } },
        () => false,
      ),
    );
  const sealed = async () => ({ queuedCount: 0, quotaExhausted: false, plaintext: null });

  await expect(read(async () => null)).resolves.toMatchObject({ bots: [] });
  await expect(read(sealed)).rejects.toBeInstanceOf(BotCatalogLockedError);
  target.unary.mockRejectedValue(new Error("connection lost"));
  await expect(read(async () => null, false)).rejects.toThrow("connection lost");
  await expect(read(sealed, false)).rejects.toThrow("connection lost");
  await expect(read(target.snapshots.readPresence, false)).resolves.toMatchObject({
    source: "snapshot",
    bots: [{ id: botId }],
  });
});

test("reads encrypted fallback, pages backwards once, and never opens a live Bot transport", async () => {
  const queryClient = createTestQueryClient();
  const target = targetForSnapshot();
  const catalog = await queryClient.fetchQuery(botCatalogQueryOptions(target, () => false));
  const options = botDetailQueryOptions(target, botId, true, () => false);
  await queryClient.fetchQuery(options);
  const conversation = createBotConversationStore(botId, () =>
    queryClient.getQueryData(options.queryKey),
  );

  expect(catalog).toMatchObject({
    source: "snapshot",
    computerName: "Workshop",
    queuedCount: 2,
    quotaExhausted: true,
  });
  expect(botInboxQueryOptions(target, () => false).enabled).toBe(false);
  expect(conversation.getState().hasEarlierMessages).toBe(true);

  await Promise.all([
    conversation.loadEarlier(target.snapshots, environmentId),
    conversation.loadEarlier(target.snapshots, environmentId),
  ]);
  expect(target.snapshots.readArchivePage).toHaveBeenCalledExactlyOnceWith(botId, "recent");
  expect(conversation.getState().view.items.map(({ seq }) => seq)).toEqual([2, 3, 4, 5]);

  queryClient.setQueryData<BotConversationRead>(options.queryKey, {
    source: "snapshot",
    snapshot: { ...snapshot, updatedAt: 101 },
    conversation: snapshot,
    main: { items: [item(4), item(5), item(6)], activeTurn: null },
    presence: null,
  });
  expect(conversation.getState().view.items.map(({ seq }) => seq)).toEqual([2, 3, 4, 5, 6]);

  await conversation.loadEarlier(target.snapshots, environmentId);
  await conversation.loadEarlier(target.snapshots, environmentId);
  expect(target.snapshots.readArchivePage).toHaveBeenLastCalledWith(botId, "old");
  expect(target.snapshots.readArchivePage).toHaveBeenCalledTimes(2);
  expect(conversation.getState().view.items.map(({ seq }) => seq)).toEqual([1, 2, 3, 4, 5, 6]);
  expect(conversation.getState().hasEarlierMessages).toBe(false);

  await expect(
    botActions(queryClient, target, botId, conversation).reply({
      cardId: card.id,
      text: "Proceed",
      operationId: "op_a",
    }),
  ).rejects.toThrow("This Bot conversation is offline.");
  expect(target.unary).not.toHaveBeenCalled();
  expect(target.conversation).not.toHaveBeenCalled();
  expect(target.stream).not.toHaveBeenCalled();
});

test("keeps a Settings card conflict typed, applies the authoritative version, and sends once", async () => {
  const queryClient = createTestQueryClient();
  const target = { ...targetForSnapshot(), avoidWake: false };
  target.unary.mockResolvedValue({
    ok: false,
    reason: "conflict",
    cardJson: JSON.stringify({ ...settingCard, version: 2 }),
  });
  const response = { ...snapshot, decisionCards: [settingCard] };
  const detailKey = [...botQueryKeys.detail(environmentKey, botId), "live"];
  const conversation = createBotConversationStore(botId, () => queryClient.getQueryData(detailKey));
  queryClient.setQueryData(detailKey, { source: "live", conversation: response, main });

  const result = await botActions(queryClient, target, botId, conversation).answer({
    cardId: settingCard.id,
    expectedVersion: 1,
    answer: { decision: "confirm" },
  });
  expect(result).toMatchObject({ ok: false, reason: "conflict" });
  expect(target.unary).toHaveBeenCalledTimes(1);
  expect(conversation.getState().view.decisionCards).toMatchObject([
    { kind: "setting", id: settingCard.id, version: 2 },
  ]);
  expect(queryClient.getQueryData(detailKey)).toMatchObject({
    conversation: { decisionCards: [{ version: 2 }] },
  });

  conversation.apply({
    kind: "snapshot",
    environmentId,
    revision: 1,
    bots: [response.bot],
    conversation: { ...response, activeTurns: [], conversations: [] },
  });
  conversation.apply({
    kind: "decision_card_updated",
    botId,
    conversationId: botId,
    revision: 2,
    bot: response.bot,
    card: settingCard,
  });
  expect(conversation.getState().view.decisionCards).toMatchObject([
    { kind: "setting", id: settingCard.id, version: 2 },
  ]);

  const otherKey = botQueryKeys.detail("other-computer", botId);
  queryClient.setQueryData(otherKey, true);
  resetBotClientState(queryClient, environmentKey);
  expect(queryClient.getQueryData(detailKey)).toBeUndefined();
  expect(queryClient.getQueryData(otherKey)).toBe(true);
});

test("window focus only refreshes a Bot conversation while its stream is disconnected", async () => {
  const queryClient = createTestQueryClient();
  const target = targetForSnapshot();
  target.unary.mockResolvedValue(botReply);
  let online = true;
  const options = botDetailQueryOptions(target, botId, false, () => online);
  queryClient.setQueryData(
    options.queryKey,
    { source: "live", conversation: snapshot, main },
    { updatedAt: Date.now() - 31_000 },
  );
  const observer = new QueryObserver(queryClient, options);
  queryClient.mount();
  const unsubscribe = observer.subscribe(() => undefined);
  try {
    focusManager.setFocused(false);
    focusManager.setFocused(true);
    await new Promise<void>(queueMicrotask);
    expect(target.unary).not.toHaveBeenCalled();

    online = false;
    focusManager.setFocused(false);
    focusManager.setFocused(true);
    await expect.poll(() => target.unary.mock.calls.length).toBe(1);
  } finally {
    unsubscribe();
    queryClient.unmount();
    focusManager.setFocused(undefined);
  }
});

test("shows the saved conversation until the computer answers, and never after", async () => {
  const deferred = <T>() => {
    let resolve!: (value: T) => void;
    const promise = new Promise<T>((done) => {
      resolve = done;
    });
    return { promise, resolve };
  };
  const open = () => {
    const queryClient = createTestQueryClient();
    const target = targetForSnapshot();
    const saved = deferred<BotReadSnapshotPlaintext>();
    const answer = deferred<typeof botReply>();
    target.snapshots.readConversation = vi.fn(() => saved.promise);
    target.unary.mockImplementation(() => answer.promise);
    const options = botDetailQueryOptions(target, botId, false, () => false, true);
    const read = queryClient.fetchQuery(options);
    const source = () => queryClient.getQueryData<BotConversationRead>(options.queryKey)?.source;
    return { queryClient, options, read, source, saved, answer };
  };

  const savedFirst = open();
  savedFirst.saved.resolve(snapshot);
  await expect.poll(savedFirst.source).toBe("snapshot");
  savedFirst.answer.resolve(botReply);
  await savedFirst.read;
  expect(savedFirst.source()).toBe("live");

  const answerFirst = open();
  answerFirst.answer.resolve(botReply);
  await answerFirst.read;
  answerFirst.saved.resolve(snapshot);
  await new Promise((done) => setTimeout(done, 0));
  expect(answerFirst.source()).toBe("live");

  // The computer was read meanwhile: that read stays when the one that still ran is cancelled.
  const streamed = open();
  streamed.saved.resolve(snapshot);
  await expect.poll(streamed.source).toBe("snapshot");
  const cancelled = streamed.read.catch(() => undefined);
  void streamed.queryClient.cancelQueries({ queryKey: streamed.options.queryKey, exact: true });
  streamed.queryClient.setQueryData<BotConversationRead>(streamed.options.queryKey, {
    source: "live",
    conversation: snapshot,
    main,
  });
  await cancelled;
  expect(streamed.source()).toBe("live");
});

test("offline, a message has the records of its attachments, and a picture the size of its place", async () => {
  // As the Runtime writes it into the read snapshot.
  const record = {
    id: "att_1",
    name: "error.png",
    mediaType: "image/png",
    size: 412_000,
    kind: { type: "image", width: 1440, height: 900 },
    bytes: { state: "kept" },
    quoted: false,
  };
  const parsed = parseBotReadSnapshot({
    ...snapshot,
    items: [item(4), { ...item(5), kind: "user_message", text: "Look", attachments: [record] }],
  });
  const target = targetForSnapshot();
  target.snapshots.readConversation = async () => parsed;
  const read = await createTestQueryClient().fetchQuery(
    botDetailQueryOptions(target, botId, true, () => false),
  );
  const { items } = createBotConversationStore(botId, () => read).getState().view;
  expect(items.at(-1)).toMatchObject({ text: "Look", attachments: [record] });
});

test("keeps the unsigned webhook transcript and its decisions in their own snapshot window", async () => {
  const id = "conv_hook";
  const window = {
    id,
    scope: "routine",
    hitId: "hit_a",
    routineId: "rtn_a",
    turnId: "turn_hook",
    webhookVerified: false,
    compactedThroughSeq: 0,
    readSeq: 0,
    items: [{ ...item(1), conversationId: id, turnId: "turn_hook" }],
  };
  const raw = {
    ...snapshot,
    routineConversations: [window],
    decisionCards: [{ ...card, conversationId: id }],
  };
  expect(() =>
    parseBotReadSnapshot({
      ...raw,
      items: [{ ...item(4), kind: "decision_card", cardId: card.id }],
    }),
  ).toThrow(BotConversationError);
  const parsed = parseBotReadSnapshot(raw);
  expect(parsed).toEqual(raw);
  const target = targetForSnapshot();
  target.snapshots.readConversation = async () => parsed;
  const read = await createTestQueryClient().fetchQuery(
    botDetailQueryOptions(target, botId, true, () => false),
  );
  const view = createBotConversationStore(botId, () => read).getState().view;
  expect(asBotResponse(view)?.routineConversations).toEqual([window]);
  expect(view.items).toEqual(snapshot.items);
  expect(() =>
    parseBotReadSnapshot({ ...raw, routineConversations: [{ ...window, turnId: "turn_a" }] }),
  ).toThrow(BotConversationError);
  expect(() => parseBotReadSnapshot({ ...raw, routineConversations: [] })).toThrow(
    BotConversationError,
  );
  expect(() =>
    parseBotReadSnapshot({ ...raw, routineConversations: [{ ...window, items: snapshot.items }] }),
  ).toThrow(BotConversationError);
});

test("keeps each Side conversation of a read snapshot in a window of its own", () => {
  const id = "side_week";
  const window = {
    id,
    scope: "side",
    title: "Plan the week",
    titleSource: "first_words",
    lastMessagePreview: "Planned.",
    lastMessageSeq: 2,
    readSeq: 1,
    unread: true,
    lastActivityAt: 7,
    archivedAt: null,
    compactedThroughSeq: 0,
    items: [{ ...item(1), conversationId: id, turnId: "turn_week" }],
  };
  const raw = { ...snapshot, sideConversations: [window] };
  expect(parseBotReadSnapshot(raw)).toEqual(raw);
  for (const broken of [
    { ...window, items: snapshot.items },
    { ...window, id: botId, items: [] },
    { ...window, title: "" },
    { ...window, scope: "main" },
  ]) {
    expect(() => parseBotReadSnapshot({ ...snapshot, sideConversations: [broken] })).toThrow(
      BotConversationError,
    );
  }
  // A snapshot from before Side conversations has another version and is refused whole.
  const { sideConversations: _, ...earlier } = snapshot;
  expect(() => parseBotReadSnapshot({ ...earlier, version: 7 })).toThrow(BotConversationError);
  expect(() => parseBotReadSnapshot(earlier)).toThrow(BotConversationError);
});

test("reads the Bot and its Main conversation together once the list names that conversation", async () => {
  const order: string[] = [];
  const open = (listed: boolean) => {
    const queryClient = createTestQueryClient();
    const target = { ...targetForSnapshot(), avoidWake: false };
    const answers: (() => void)[] = [];
    const answer = (call: FakeRpcCall, reply: unknown) => {
      order.push(call.method);
      return new Promise((done) => answers.push(() => done(reply)));
    };
    target.unary.mockImplementation((call) => answer(call, botReply));
    target.conversation.mockImplementation((call) => answer(call, mainReply));
    if (listed) {
      queryClient.setQueryData([...botQueryKeys.list(environmentKey), "live"], {
        bots: [snapshot.bot],
      });
    }
    const read = queryClient.fetchQuery(botDetailQueryOptions(target, botId, false, () => false));
    return { target, read, answers };
  };

  const together = open(true);
  await expect.poll(() => order.toSorted()).toEqual(["GetBot", "GetBotConversation"]);
  for (const done of together.answers) done();
  await expect(together.read).resolves.toEqual({
    source: "live",
    conversation: expect.objectContaining({ bot: snapshot.bot, decisionCards: [card] }),
    main: { ...main, waits: [] },
  });
  expect(together.target.conversation.mock.calls[0]?.[0].input).toEqual({
    botId,
    conversationId: snapshot.bot.ownerConversationId,
  });

  // Without the list, the Bot says which conversation is its Main conversation.
  order.length = 0;
  const inTurn = open(false);
  await expect.poll(() => order).toEqual(["GetBot"]);
  inTurn.answers[0]?.();
  await expect.poll(() => order).toEqual(["GetBot", "GetBotConversation"]);
  inTurn.answers[1]?.();
  await expect(inTurn.read).resolves.toMatchObject({ source: "live", main });
});

test("a write lands in the conversation that it names, here and in the saved read", () => {
  const queryClient = createTestQueryClient();
  const detailKey = [...botQueryKeys.detail(environmentKey, botId), "live"];
  const conversation = createBotConversationStore(botId, () => queryClient.getQueryData(detailKey));
  const side = {
    ...mainConversationSummary(snapshot.bot),
    id: "side_1",
    scope: "side" as const,
    title: "Refunds",
    titleSource: "bot" as const,
  };
  queryClient.setQueryData(detailKey, {
    source: "live",
    conversation: snapshot,
    main,
    conversationList: [side],
  });
  conversation.apply({
    kind: "snapshot",
    environmentId,
    revision: 1,
    bots: [snapshot.bot],
    conversation: { ...snapshot, activeTurns: [], conversations: [] },
  });
  const said = (conversationId: string, seq: number) => ({
    bot: snapshot.bot,
    userItem: { ...item(seq), id: `${conversationId}_${seq}`, conversationId },
  });
  const write = (response: ReturnType<typeof said>) =>
    applyBotWrite(
      queryClient,
      environmentKey,
      botId,
      (state) => addBotMessage(state, response),
      conversation,
    );
  write(said("routine_1", 1));
  write(said(botId, 6));

  const { live } = conversation.store.getState();
  expect(botConversationContent(live, "routine_1").items.map(({ seq }) => seq)).toEqual([1]);
  expect(conversation.getState().view.items.map(({ seq }) => seq)).toEqual([4, 5, 6]);
  // The saved read holds the Bot and its Main conversation, and nothing of another one.
  expect(
    queryClient.getQueryData<BotConversationRead>(detailKey)?.main.items.map(({ seq }) => seq),
  ).toEqual([4, 5, 6]);
  // The list that the stream gave stays, for the next page of this Bot.
  expect(queryClient.getQueryData<BotConversationRead>(detailKey)).toMatchObject({
    conversationList: [side],
  });
});

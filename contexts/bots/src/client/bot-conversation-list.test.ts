import { BotsService } from "@sigo/daemon-protocol";
import { serveTestRpc } from "@sigo/daemon-protocol/testing";
import { expect, test } from "vitest";

import {
  BotConversationError,
  createBotConversationStore,
  listBotConversations,
  projectBotConversation,
  sendBotMessage,
  type BotConversationRead,
} from "../client.ts";
import {
  BOT_CONVERSATION_PROTOCOL_VERSION,
  botConversationSummarySchema,
  botStreamEventSchema,
  type BotConversationSummary,
  type BotReadSnapshotPlaintext,
  type BotSummary,
} from "../contract.ts";

const botId = "bot_123456abcdef";
const mainId = botId;

function protoSummary(fields: { id: string; scope: string; lastActivityAt: number }) {
  const side = fields.scope === "side";
  return {
    ...fields,
    title: side ? `Topic ${fields.id}` : "",
    titleSource: side ? "first_words" : "",
    lastMessagePreview: "Done.",
    lastMessageSeq: 4,
    readSeq: 2,
    unread: true,
  };
}

function summary(
  id: string,
  lastActivityAt: number,
  more: Partial<BotConversationSummary> = {},
): BotConversationSummary {
  return {
    id,
    scope: "side",
    title: `Topic ${id}`,
    titleSource: "first_words",
    lastMessagePreview: "Done.",
    lastMessageSeq: 4,
    readSeq: 2,
    unread: true,
    lastActivityAt,
    archivedAt: null,
    ...more,
  };
}

const mainSummary = summary(mainId, 1, { scope: "main", title: "", titleSource: null });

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
  status: "active",
  createdAt: 1,
  updatedAt: 2,
  lastActivityAt: 2,
  lastMessagePreview: "",
  lastMessageSeq: 0,
  readSeq: 0,
  unread: false,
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

function protoBot() {
  return { ...bot, hasPausedAt: false, pausedAt: 0, guardrails: [] };
}

test("lists the conversations of a Bot with its owner as the Runtime orders them", async () => {
  const asked: string[] = [];
  const rpc = await serveTestRpc((server) => {
    server.handleUnary(BotsService.method.listBotConversations, async (request) => {
      asked.push(request.botId);
      return {
        conversations: [
          protoSummary({ id: mainId, scope: "main", lastActivityAt: 1 }),
          protoSummary({ id: "side_new", scope: "side", lastActivityAt: 9 }),
          { ...protoSummary({ id: "side_old", scope: "side", lastActivityAt: 3 }), archivedAt: 5 },
        ],
      };
    });
  });
  expect(await listBotConversations(rpc, botId)).toEqual([
    mainSummary,
    summary("side_new", 9),
    summary("side_old", 3, { archivedAt: 5 }),
  ]);
  expect(asked).toEqual([botId]);
});

test("refuses a list without Main first or with a Side conversation that has no title", async () => {
  let conversations = [protoSummary({ id: "side_new", scope: "side", lastActivityAt: 9 })];
  const rpc = await serveTestRpc((server) => {
    server.handleUnary(BotsService.method.listBotConversations, async () => ({ conversations }));
  });
  await expect(listBotConversations(rpc, botId)).rejects.toBeInstanceOf(BotConversationError);
  conversations = [
    protoSummary({ id: mainId, scope: "main", lastActivityAt: 1 }),
    { ...protoSummary({ id: "side_new", scope: "side", lastActivityAt: 9 }), title: "" },
  ];
  await expect(listBotConversations(rpc, botId)).rejects.toBeInstanceOf(BotConversationError);
  expect(botConversationSummarySchema.safeParse({ ...mainSummary, archivedAt: 3 }).success).toBe(
    false,
  );
});

test("a first message says that it opens its conversation, and may be answered by the one it opened before", async () => {
  const requests: { conversationId: string; opensConversation: boolean }[] = [];
  const rpc = await serveTestRpc((server) => {
    server.handleUnary(BotsService.method.sendBotMessage, async (request) => {
      requests.push({
        conversationId: request.conversationId,
        opensConversation: request.opensConversation,
      });
      return {
        conversationId: "side_first",
        bot: protoBot(),
        turnId: "turn_1",
        steered: false,
        userItem: {
          kind: "user_message",
          id: "item_1",
          botId,
          conversationId: "side_first",
          seq: 1,
          turnId: "turn_1",
          text: "Plan the week",
          parts: [],
          createdAt: 3,
          payloadJson: JSON.stringify({
            turnId: "turn_1",
            text: "Plan the week",
            source: { kind: "trusted_device" },
          }),
        },
      };
    });
  });
  const message = { botId, text: "Plan the week", operationId: "op_1" };
  const opened = await sendBotMessage(rpc, {
    ...message,
    conversationId: "side_retry",
    opensConversation: true,
  });
  expect(opened.conversationId).toBe("side_first");
  // A message to a conversation that exists must come back from that conversation.
  await expect(
    sendBotMessage(rpc, { ...message, conversationId: "side_retry" }),
  ).rejects.toBeInstanceOf(BotConversationError);
  expect(requests).toEqual([
    { conversationId: "side_retry", opensConversation: true },
    { conversationId: "side_retry", opensConversation: false },
  ]);
});

test("an attachment that was removed while this client was away is gone when it reads again", () => {
  const item = (state: "kept" | "removed") => ({
    kind: "user_message" as const,
    id: "item_1",
    botId,
    conversationId: "side_a",
    seq: 1,
    turnId: "turn_1",
    text: "Look",
    source: { kind: "trusted_device" as const },
    createdAt: 1,
    attachments: [
      {
        id: "att_1",
        name: "shot.png",
        mediaType: "image/png",
        size: 4,
        kind: { type: "file" as const },
        bytes: state === "kept" ? { state } : { state, reason: "by_owner" as const },
        quoted: false,
      },
    ],
  });
  const shown = (streamed: "kept" | "removed", read: "kept" | "removed") =>
    projectBotConversation(
      { items: [item(streamed)], activeTurn: null },
      { items: [item(read)], activeTurn: null },
      true,
    ).items;
  expect(shown("kept", "removed")).toEqual([item("removed")]);
  expect(shown("removed", "kept")).toEqual([item("removed")]);
});

test("the stream keeps the list of conversations in order as each of them changes", () => {
  const conversation = createBotConversationStore(botId);
  const list = () => conversation.store.getState().live.conversationList.map(({ id }) => id);
  const updated = (changed: BotConversationSummary) =>
    conversation.apply(
      botStreamEventSchema.parse({
        kind: "conversation_updated",
        revision: 2,
        botId,
        conversation: changed,
      }),
    );
  expect(list()).toEqual([]);
  conversation.apply({
    kind: "snapshot",
    revision: 1,
    environmentId: "env",
    bots: [bot],
    conversation: {
      bot,
      outsideConversations: [],
      documents: [],
      decisionCards: [],
      activeTurns: [],
      conversations: [mainSummary, summary("side_b", 7), summary("side_a", 5)],
    },
  });
  expect(list()).toEqual([mainId, "side_b", "side_a"]);

  // A new message moves its conversation up, and a conversation that is new here appears.
  updated(summary("side_a", 9, { unread: false, readSeq: 4 }));
  updated(summary("side_c", 8));
  expect(list()).toEqual([mainId, "side_a", "side_c", "side_b"]);
  expect(conversation.store.getState().live.conversationList[1]).toMatchObject({
    unread: false,
    readSeq: 4,
  });

  // Main stays first whatever its time, an archived conversation goes last, and the event of
  // another Bot changes nothing.
  updated({ ...mainSummary, lastActivityAt: 0, unread: false });
  updated(summary("side_a", 9, { archivedAt: 10 }));
  conversation.apply({
    kind: "conversation_updated",
    revision: 3,
    botId: "bot_other0000001",
    conversation: summary("side_z", 99),
  });
  expect(list()).toEqual([mainId, "side_c", "side_b", "side_a"]);
});

test("a snapshot after a reconnect takes away what was deleted meanwhile, and nothing else", () => {
  const conversation = createBotConversationStore(botId);
  const snapshot = (conversations: readonly BotConversationSummary[]) =>
    conversation.apply({
      kind: "snapshot",
      revision: 1,
      environmentId: "env",
      bots: [bot],
      conversation: {
        bot,
        outsideConversations: [],
        documents: [],
        decisionCards: [],
        activeTurns: [],
        conversations,
      },
    });
  const said = (conversationId: string) =>
    conversation.apply(
      botStreamEventSchema.parse({
        kind: "conversation_item",
        revision: 2,
        botId,
        conversationId,
        item: {
          id: `item_${conversationId}`,
          botId,
          conversationId,
          seq: 1,
          createdAt: 1,
          kind: "user_message",
          text: "Hello",
          source: { kind: "trusted_device" },
          turnId: "turn_1",
        },
      }),
    );
  snapshot([mainSummary, summary("side_gone", 7), summary("side_kept", 5)]);
  // A Routine conversation is in no list, and one that was just opened is not in it yet.
  const held = [mainId, "side_gone", "side_kept", "routine_morning", "side_new"];
  for (const id of held) said(id);
  conversation.disconnect();
  snapshot([mainSummary, summary("side_kept", 5)]);
  expect(Object.keys(conversation.store.getState().live.conversations)).toEqual(
    held.filter((id) => id !== "side_gone"),
  );
});

test("a Bot read from the snapshot it saved lists Main and its Side conversations", () => {
  const side = summary("side_saved", 7, { unread: false, readSeq: 4 });
  const saved = { ...bot, lastMessagePreview: "Hello", lastMessageSeq: 5, readSeq: 4 };
  const snapshot: BotReadSnapshotPlaintext = {
    version: BOT_CONVERSATION_PROTOCOL_VERSION,
    environmentId: "env",
    environmentName: "Workshop",
    updatedAt: 9,
    bot: saved,
    items: [],
    archivePages: [],
    documents: [],
    decisionCards: [],
    routineConversations: [],
    outsideConversations: [],
    sideConversations: [{ ...side, scope: "side", items: [], compactedThroughSeq: 0 }],
  };
  const read: BotConversationRead = {
    source: "snapshot",
    conversation: snapshot,
    main: { items: [], activeTurn: null },
    snapshot,
    presence: null,
  };
  const conversation = createBotConversationStore(botId, () => read);
  expect(conversation.getState().view.conversationList).toEqual([
    {
      ...mainSummary,
      lastMessagePreview: "Hello",
      lastMessageSeq: 5,
      readSeq: 4,
      unread: true,
      lastActivityAt: saved.lastActivityAt,
    },
    side,
  ]);
});

test("the list that the stream brought stays while the computer is away", () => {
  const read: BotConversationRead = {
    source: "live",
    conversation: { bot, outsideConversations: [], documents: [], decisionCards: [] },
    main: { items: [], activeTurn: null },
  };
  const conversation = createBotConversationStore(botId, () => read);
  conversation.apply({
    kind: "snapshot",
    revision: 1,
    environmentId: "env",
    bots: [bot],
    conversation: {
      ...read.conversation,
      activeTurns: [],
      conversations: [mainSummary, summary("side_b", 7)],
    },
  });
  conversation.disconnect();
  expect(conversation.getState().view.conversationList.map(({ id }) => id)).toEqual([
    mainId,
    "side_b",
  ]);
});

test("a page that opens before its stream answers shows the list that another page of the Bot had", () => {
  const read: BotConversationRead = {
    source: "live",
    conversation: {
      bot,
      outsideConversations: [],
      documents: [],
      decisionCards: [],
    },
    main: { items: [], activeTurn: null },
    conversationList: [mainSummary, summary("side_new", 9)],
  };
  const page = createBotConversationStore(botId, () => read);
  expect(page.getState().view.conversationList.map(({ id }) => id)).toEqual([mainId, "side_new"]);
});

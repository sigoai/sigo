import { BotsService, DaemonRpcError, DOMAIN_CODES, StatusCode } from "@sigo/daemon-protocol";
import { serveTestRpc } from "@sigo/daemon-protocol/testing";
import { expect, test } from "vitest";

import {
  archiveBotConversation,
  createBotConversationStore,
  deleteBotConversation,
  renameBotConversation,
} from "../client.ts";
import {
  botStreamEventSchema,
  type BotConversationSummary,
  type BotDecisionCardView,
  type BotSummary,
} from "../contract.ts";

const botId = "bot_123456abcdef";
const mainId = botId;

function summary(id: string, more: Partial<BotConversationSummary> = {}): BotConversationSummary {
  return {
    id,
    scope: "side",
    title: `Topic ${id}`,
    titleSource: "first_words",
    lastMessagePreview: "Done.",
    lastMessageSeq: 4,
    readSeq: 2,
    unread: true,
    lastActivityAt: 5,
    archivedAt: null,
    ...more,
  };
}

const mainSummary = summary(mainId, { scope: "main", title: "", titleSource: null });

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
  unread: true,
  needsYouCount: 2,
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

function protoBot(fields: Partial<BotSummary> = {}) {
  return { ...bot, ...fields, hasPausedAt: false, pausedAt: 0, guardrails: [] };
}

function protoSummary(listed: BotConversationSummary) {
  const { archivedAt, titleSource, ...rest } = listed;
  return { ...rest, titleSource: titleSource ?? "", ...(archivedAt !== null && { archivedAt }) };
}

function card(id: string, conversationId: string): BotDecisionCardView {
  return {
    id,
    botId,
    conversationId,
    kind: "question",
    status: "pending",
    version: 1,
    createdAt: 1,
    updatedAt: 1,
    payload: { title: "Which one?", prompt: "Pick one.", options: [], allowFreeText: true },
  };
}

test("each change of a Side conversation asks the Runtime for that conversation of that Bot", async () => {
  const asked: unknown[] = [];
  const rpc = await serveTestRpc((server) => {
    server.handleUnary(BotsService.method.renameBotConversation, async (request) => {
      asked.push(["rename", request.botId, request.conversationId, request.title]);
      return {
        conversation: protoSummary(summary("side_a", { title: "Refunds", titleSource: "owner" })),
      };
    });
    server.handleUnary(BotsService.method.archiveBotConversation, async (request) => {
      asked.push(["archive", request.botId, request.conversationId]);
      return {
        conversation: protoSummary(summary("side_a", { archivedAt: 9 })),
        bot: protoBot({ unread: false }),
      };
    });
    server.handleUnary(BotsService.method.deleteBotConversation, async (request) => {
      asked.push(["delete", request.botId, request.conversationId]);
      return { deleted: request.conversationId === "side_a", bot: protoBot({ needsYouCount: 1 }) };
    });
  });
  const target = { botId, conversationId: "side_a" };

  expect(await renameBotConversation(rpc, { ...target, title: " Refunds " })).toEqual(
    summary("side_a", { title: "Refunds", titleSource: "owner" }),
  );
  expect(await archiveBotConversation(rpc, target)).toEqual({
    conversation: summary("side_a", { archivedAt: 9 }),
    bot: { ...bot, unread: false },
  });
  expect(await deleteBotConversation(rpc, target)).toEqual({
    deleted: true,
    bot: { ...bot, needsYouCount: 1 },
  });
  // A conversation that was deleted before is no failure.
  expect(await deleteBotConversation(rpc, { botId, conversationId: "side_b" })).toMatchObject({
    deleted: false,
  });
  expect(asked).toEqual([
    ["rename", botId, "side_a", " Refunds "],
    ["archive", botId, "side_a"],
    ["delete", botId, "side_a"],
    ["delete", botId, "side_b"],
  ]);
});

test.each([
  [
    "is no Side conversation",
    StatusCode.FAILED_PRECONDITION,
    DOMAIN_CODES.BOT_CONVERSATION_NOT_SIDE,
    "The Main conversation cannot be renamed. Choose a Side conversation.",
  ],
  [
    "was deleted",
    StatusCode.NOT_FOUND,
    DOMAIN_CODES.BOT_CONVERSATION_NOT_FOUND,
    "This conversation was deleted. Write in the Main conversation or start a new one.",
  ],
])(
  "a conversation that %s refuses with a code and a sentence to show",
  async (_why, status, code, sentence) => {
    const rpc = await serveTestRpc((server) => {
      for (const method of [
        BotsService.method.renameBotConversation,
        BotsService.method.archiveBotConversation,
        BotsService.method.deleteBotConversation,
      ])
        server.handleUnary(method, async () => {
          throw new DaemonRpcError(status, code, sentence);
        });
    });
    const target = { botId, conversationId: mainId };
    for (const refused of [
      renameBotConversation(rpc, { ...target, title: "Mine" }),
      archiveBotConversation(rpc, target),
      deleteBotConversation(rpc, target),
    ])
      await expect(refused).rejects.toMatchObject({ domainCode: code, rpcMessage: sentence });
  },
);

test("a deleted conversation leaves the list, and its messages, its turn and its cards go with it", () => {
  const conversation = createBotConversationStore(botId);
  const live = () => conversation.store.getState().live;
  conversation.apply({
    kind: "snapshot",
    revision: 1,
    environmentId: "env",
    bots: [bot],
    conversation: {
      bot,
      outsideConversations: [],
      documents: [],
      decisionCards: [card("card_main", mainId), card("card_gone", "side_gone")],
      activeTurns: [{ conversationId: "side_gone", turnId: "turn_gone", startedAt: 3, parts: [] }],
      conversations: [mainSummary, summary("side_gone"), summary("side_kept")],
    },
  });
  conversation.apply({
    kind: "conversation_item",
    revision: 2,
    botId,
    conversationId: "side_kept",
    item: {
      kind: "user_message",
      id: "item_kept",
      botId,
      conversationId: "side_kept",
      seq: 1,
      text: "Keep this",
      createdAt: 2,
    },
  });
  expect(Object.keys(live().conversations).toSorted()).toEqual(["side_gone", "side_kept"]);

  // The deletion of another Bot's conversation changes nothing here.
  const before = live();
  conversation.apply({
    kind: "conversation_deleted",
    revision: 3,
    botId: "bot_other0000001",
    conversationId: "side_gone",
    bot: { ...bot, id: "bot_other0000001" },
  });
  expect(live()).toBe(before);

  conversation.apply(
    botStreamEventSchema.parse({
      kind: "conversation_deleted",
      revision: 4,
      botId,
      conversationId: "side_gone",
      bot: { ...bot, needsYouCount: 1 },
    }),
  );
  expect(live().conversationList.map(({ id }) => id)).toEqual([mainId, "side_kept"]);
  expect(Object.keys(live().conversations)).toEqual(["side_kept"]);
  expect(live().decisionCards.map(({ id }) => id)).toEqual(["card_main"]);
  expect(live().bot?.needsYouCount).toBe(1);
  // Deleted here before the event came, as by the answer to the call: the event changes nothing more.
  conversation.apply({
    kind: "conversation_deleted",
    revision: 5,
    botId,
    conversationId: "side_gone",
    bot: { ...bot, needsYouCount: 1 },
  });
  expect(live().conversationList.map(({ id }) => id)).toEqual([mainId, "side_kept"]);
});

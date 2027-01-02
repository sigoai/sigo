import {
  BotsService,
  TasksService,
  DaemonRpcError,
  DOMAIN_CODES,
  LivePreviewService,
  LocalTaskWait,
  StatusCode,
} from "@sigo/daemon-protocol";
import { serveTestRpc } from "@sigo/daemon-protocol/testing";
import { describe, expect, it } from "vitest";

import {
  answerDecisionCard,
  createBot,
  deleteBot,
  getBot,
  getBotConversation,
  getBotDocument,
  isModelNotReady,
  listBotInbox,
  listBots,
  markBotRead,
  openLivePreview,
  replyDecisionCard,
  saveBotDocument,
  sendBotMessage,
  stopBotTurn,
  streamBots,
  updateBot,
  updateBotPolicy,
  wakeLivePreview,
} from "../client.ts";
import {
  BOT_CONVERSATION_PROTOCOL_VERSION,
  createDefaultBotGuardrails,
  type BotStreamEvent,
} from "../contract.ts";

function makeProtoSummary(id = "bot_123456abcdef", name = "Nova", status = "active") {
  const now = 1_734_200_000_000;
  return {
    id,
    ownerConversationId: id,
    ownerConversationScope: "main" as const,
    environmentId: "env-local",
    name,
    preset: "blank",
    avatar: { seed: 5, tone: 2 },
    responsibility: "Keep builds green",
    runtime: "local",
    agentDriver: "claude-code",
    status,
    createdAt: now,
    updatedAt: now,
    lastActivityAt: now,
    lastMessagePreview: `I am ${name}.`,
    lastMessageSeq: 2,
    readSeq: 2,
    unread: false,
    needsYouCount: 0,
    inProgressCount: 0,
    hasPausedAt: status === "paused",
    pausedAt: status === "paused" ? now : 0,
    soulUpdatedAt: now,
    soulUpdatedBy: "user",
    memoryUpdatedAt: now,
    memoryUpdatedBy: "user",
    memoryNoteCount: 1,
    autonomyLevel: "answer_for_me",
    guardrails: createDefaultBotGuardrails().map((rule) => ({
      id: rule.id,
      label: rule.label,
      description: rule.description,
      enabled: rule.enabled,
      nonDelegable: rule.nonDelegable,
      pattern: rule.pattern ?? "",
    })),
  };
}

describe("BotsService client", () => {
  it("routes Bots CRUD and Materials through generated BotsService", async () => {
    const rpc = await serveTestRpc((server) => {
      const summary = makeProtoSummary();

      server.handleUnary(BotsService.method.listBots, async () => ({
        environmentId: "env-local",
        revision: 3,
        bots: [summary],
      }));
      server.handleUnary(BotsService.method.createBot, async (req) => ({
        bot: makeProtoSummary("bot_created00001", req.name),
        items: [
          {
            kind: "system_notice",
            id: "item_1",
            botId: "bot_created00001",
            conversationId: "bot_created00001",
            seq: 1,
            turnId: "",
            code: "created",
            text: "Just created · running on this computer",
            parts: [],
            createdAt: summary.createdAt,
            payloadJson: JSON.stringify({
              code: "created",
              text: "Just created · running on this computer",
            }),
          },
        ],
        documents: [
          {
            kind: "soul",
            fileName: "SOUL.md",
            content: `# ${req.name}\n`,
            updatedAt: summary.createdAt,
            updatedBy: "user",
            undoableChanges: [],
            undoneChanges: [],
          },
          {
            kind: "memory",
            fileName: "MEMORY.md",
            content: "# Memory\n\nNo saved notes yet.\n",
            updatedAt: summary.createdAt,
            updatedBy: "user",
            undoableChanges: [],
            undoneChanges: [],
          },
        ],
      }));
      server.handleUnary(BotsService.method.getBot, async (req) => {
        if (req.botId === "bot_missing00001") {
          throw new DaemonRpcError(StatusCode.NOT_FOUND, DOMAIN_CODES.BOT_NOT_FOUND, "Bot missing");
        }
        if (req.protocolVersion !== BOT_CONVERSATION_PROTOCOL_VERSION) {
          throw new DaemonRpcError(
            StatusCode.FAILED_PRECONDITION,
            DOMAIN_CODES.BOT_CONVERSATION_VERSION_MISMATCH,
            "Mismatch",
          );
        }
        return {
          protocolVersion: BOT_CONVERSATION_PROTOCOL_VERSION,
          outsideConversations: [],
          bot: summary,
          documents: [],
        };
      });
      server.handleUnary(BotsService.method.updateBot, async (req) => ({
        bot: makeProtoSummary(
          req.botId,
          req.action === "rename" ? req.name : summary.name,
          req.action === "pause" ? "paused" : "active",
        ),
      }));
      server.handleUnary(BotsService.method.deleteBot, async (req) => ({
        deleted: true,
        botId: req.botId,
      }));
      server.handleUnary(BotsService.method.getBotDocument, async (req) => ({
        document: {
          kind: req.kind,
          fileName: req.kind === "soul" ? "SOUL.md" : "MEMORY.md",
          content: "# Soul\n",
          updatedAt: summary.createdAt,
          updatedBy: "user",
          undoableChanges: [],
          undoneChanges: [],
        },
      }));
      server.handleUnary(BotsService.method.saveBotDocument, async (req) => ({
        document: {
          kind: req.kind,
          fileName: req.kind === "soul" ? "SOUL.md" : "MEMORY.md",
          content: req.content,
          updatedAt: summary.createdAt + 100,
          updatedBy: "user",
          undoableChanges: [],
          undoneChanges: [],
        },
        bot: summary,
      }));
    });

    const listed = await listBots(rpc);
    expect(listed.environmentId).toBe("env-local");
    expect(listed.bots).toHaveLength(1);

    const created = await createBot(rpc, {
      name: "Sentinel",
      preset: "blank",
      avatar: { seed: 2, tone: 2 },
    });
    expect(created.bot.name).toBe("Sentinel");
    expect(created.documents).toHaveLength(2);

    const fetched = await getBot(rpc, "bot_123456abcdef");
    expect(fetched.bot.id).toBe("bot_123456abcdef");

    await expect(getBot(rpc, "bot_missing00001")).rejects.toMatchObject({
      name: "BotConversationError",
      kind: "not_found",
    });

    const updated = await updateBot(rpc, {
      botId: "bot_123456abcdef",
      action: "pause",
    });
    expect(updated.bot.status).toBe("paused");
    expect(updated.bot.pausedAt).not.toBeNull();

    const doc = await getBotDocument(rpc, "bot_123456abcdef", "soul");
    expect(doc.document.fileName).toBe("SOUL.md");

    const saved = await saveBotDocument(rpc, "bot_123456abcdef", "soul", "# Updated\n");
    expect(saved.document.content).toBe("# Updated\n");

    const deleted = await deleteBot(rpc, "bot_123456abcdef");
    expect(deleted).toEqual({ deleted: true, botId: "bot_123456abcdef" });
  });

  it("reads a conversation of any kind with one call and refuses content of another conversation", async () => {
    const botId = "bot_123456abcdef";
    const said = (conversationId: string, seq: number, text: string) => ({
      kind: "user_message",
      id: `${conversationId}_${seq}`,
      botId,
      conversationId,
      seq,
      turnId: "turn_1",
      code: "",
      text: "",
      parts: [],
      createdAt: seq,
      payloadJson: JSON.stringify({ turnId: "turn_1", text, source: { kind: "trusted_device" } }),
    });
    const turn = (conversationId: string) =>
      JSON.stringify({ conversationId, turnId: "turn_1", startedAt: 5, parts: [] });
    const asked: string[] = [];
    const rpc = await serveTestRpc((server) => {
      server.handleUnary(BotsService.method.getBotConversation, async (req) => {
        asked.push(req.conversationId);
        if (req.conversationId === "gone") {
          throw new DaemonRpcError(StatusCode.NOT_FOUND, DOMAIN_CODES.BOT_NOT_FOUND, "Not found");
        }
        if (req.conversationId === "mixed") {
          return {
            items: [said(botId, 1, "Not yours")],
            activeTurnJson: "",
            compactedThroughSeq: 0,
          };
        }
        if (req.conversationId === "wrong_turn") {
          return { items: [], activeTurnJson: turn(botId), compactedThroughSeq: 0 };
        }
        return {
          items: [said(req.conversationId, 1, "Hello"), said(req.conversationId, 2, "Again")],
          activeTurnJson: req.conversationId === "routine_1" ? turn("routine_1") : "",
          compactedThroughSeq: req.conversationId === "group_1" ? 1 : 0,
        };
      });
    });

    // Main, Routine and Outside conversations are read the same way.
    const main = await getBotConversation(rpc, botId, botId);
    expect(main.items.map((item) => [item.conversationId, item.seq])).toEqual([
      [botId, 1],
      [botId, 2],
    ]);
    expect(main.activeTurn).toBeNull();
    const routine = await getBotConversation(rpc, botId, "routine_1");
    expect(routine.activeTurn).toMatchObject({ conversationId: "routine_1", turnId: "turn_1" });
    expect((await getBotConversation(rpc, botId, "group_1")).compactedThroughSeq).toBe(1);
    expect(asked).toEqual([botId, "routine_1", "group_1"]);

    await expect(getBotConversation(rpc, botId, "mixed")).rejects.toMatchObject({
      kind: "invalid_response",
    });
    await expect(getBotConversation(rpc, botId, "wrong_turn")).rejects.toMatchObject({
      kind: "invalid_response",
    });
    await expect(getBotConversation(rpc, botId, "gone")).rejects.toMatchObject({
      kind: "not_found",
    });
  });

  it("surfaces structured runtime_unavailable errors cleanly", async () => {
    const rpc = await serveTestRpc((server) => {
      server.handleUnary(BotsService.method.listBots, async () => {
        throw new DaemonRpcError(
          StatusCode.UNAVAILABLE,
          DOMAIN_CODES.RUNTIME_UNAVAILABLE,
          "Runtime unavailable",
        );
      });
    });

    await expect(listBots(rpc)).rejects.toMatchObject({
      domainCode: DOMAIN_CODES.RUNTIME_UNAVAILABLE,
      status: StatusCode.UNAVAILABLE,
    });
  });

  it("routes turn chat, stop, mark-read, decision cards, stream, and the model_not_ready refusal", async () => {
    const now = 1_734_200_000_000;
    const summary = makeProtoSummary();
    const cardView = {
      id: "card_0001",
      botId: summary.id,
      conversationId: summary.id,
      kind: "guardrail" as const,
      status: "pending" as const,
      version: 1,
      createdAt: now,
      updatedAt: now,
      payload: {
        title: "Approve external send",
        ruleId: "external_send",
        ruleLabel: "Outbound action requires approval",
        actionCommand: "bot_external_send",
        detail: "Confirm outbound call",
        toolName: "bot_external_send",
      },
    };
    const readiness = {
      state: "no_model" as const,
      fix: { kind: "open_model_settings" as const },
      checkedAt: null,
    };

    const rpc = await serveTestRpc((server) => {
      server.handleUnary(BotsService.method.sendBotMessage, async (req) => {
        if (req.text === "FAIL_412") {
          throw new DaemonRpcError(
            StatusCode.FAILED_PRECONDITION,
            DOMAIN_CODES.MODEL_NOT_READY,
            "No model configured",
            { model_readiness: JSON.stringify(readiness) },
          );
        }
        return {
          bot: summary,
          conversationId: req.conversationId,
          turnId: "turn_0001",
          userItem: {
            kind: "user_message",
            id: "item_u1",
            botId: req.botId,
            conversationId: req.botId,
            seq: 3,
            turnId: "turn_0001",
            code: "",
            text: req.text,
            parts: [],
            createdAt: now,
            payloadJson: JSON.stringify({
              kind: "user_message",
              source: { kind: "trusted_device" as const },
              id: "item_u1",
              botId: req.botId,
              conversationId: req.botId,
              seq: 3,
              turnId: "turn_0001",
              text: req.text,
              createdAt: now,
            }),
          },
          steered: false,
        };
      });
      server.handleUnary(BotsService.method.stopBotTurn, async () => ({
        status: "stopped",
        reason: "",
      }));
      server.handleUnary(BotsService.method.markBotRead, async () => ({
        bot: summary,
      }));
      server.handleUnary(BotsService.method.answerDecisionCard, async () => ({
        ok: true,
        cardJson: JSON.stringify({ ...cardView, status: "answered", version: 2 }),
        bot: summary,
        reason: "",
        detail: "",
      }));
      server.handleUnary(BotsService.method.replyDecisionCard, async (req) => ({
        bot: summary,
        userItem: {
          kind: "user_message",
          id: "item_u2",
          botId: req.botId,
          conversationId: req.botId,
          seq: 4,
          turnId: "turn_0002",
          code: "",
          text: req.text,
          parts: [],
          createdAt: now,
          payloadJson: JSON.stringify({
            kind: "user_message",
            source: { kind: "trusted_device" as const },
            id: "item_u2",
            botId: req.botId,
            conversationId: req.botId,
            seq: 4,
            turnId: "turn_0002",
            text: req.text,
            createdAt: now,
          }),
        },
      }));
      server.handleServerStream(BotsService.method.streamBots, async function* () {
        yield {
          kind: "snapshot",
          revision: 4,
          eventJson: JSON.stringify({
            kind: "snapshot",
            protocolVersion: BOT_CONVERSATION_PROTOCOL_VERSION,
            revision: 4,
            environmentId: "env-local",
            bots: [],
          }),
        };
        yield {
          kind: "heartbeat",
          revision: 4,
          eventJson: JSON.stringify({
            kind: "heartbeat",
            revision: 4,
            at: now,
          }),
        };
      });
    });

    const sent = await sendBotMessage(rpc, {
      botId: summary.id,
      conversationId: summary.id,
      text: "Hello",
      operationId: "op_1",
    });
    expect(sent.turnId).toBe("turn_0001");
    expect(sent.userItem.kind).toBe("user_message");

    const refusalError = await sendBotMessage(rpc, {
      botId: summary.id,
      conversationId: summary.id,
      text: "FAIL_412",
      operationId: "op_412",
    }).catch((err: unknown) => err);
    expect(isModelNotReady(refusalError)).toBe(true);
    expect(refusalError).toMatchObject({
      status: StatusCode.FAILED_PRECONDITION,
      details: { model_readiness: JSON.stringify(readiness) },
    });

    const stopped = await stopBotTurn(rpc, {
      botId: summary.id,
      conversationId: summary.id,
      turnId: "turn_0001",
    });
    expect(stopped).toEqual({ status: "stopped" });

    const marked = await markBotRead(rpc, summary.id, summary.id, 3);
    expect(marked.bot.id).toBe(summary.id);

    const answered = await answerDecisionCard(rpc, {
      botId: summary.id,
      cardId: "card_0001",
      expectedVersion: 1,
      answer: { decision: "approve" },
    });
    expect(answered.ok).toBe(true);

    const replied = await replyDecisionCard(rpc, {
      botId: summary.id,
      cardId: "card_0001",
      text: "Proceed",
      operationId: "op_reply",
    });
    expect(replied.userItem).toMatchObject({ kind: "user_message", text: "Proceed" });

    const events: BotStreamEvent[] = [];
    await streamBots(rpc, { botId: summary.id, onEvent: (event) => events.push(event) });
    expect(events).toEqual([
      { kind: "snapshot", revision: 4, environmentId: "env-local", bots: [] },
      { kind: "heartbeat", revision: 4, at: now },
    ]);
  });

  it("changes the policy of a Bot and reads what waits for its owner", async () => {
    const summary = makeProtoSummary();
    const rpc = await serveTestRpc((server) => {
      server.handleUnary(BotsService.method.updateBotPolicy, async (req) => ({
        bot: { ...summary, autonomyLevel: req.autonomyLevel || summary.autonomyLevel },
      }));
      server.handleUnary(TasksService.method.getBotInbox, async () => ({
        environmentId: "env-local",
        revision: 9,
        localTasks: {
          entries: [
            {
              taskId: "task_0001",
              botId: summary.id,
              title: "Fix the login page",
              waitsFor: LocalTaskWait.REVIEW,
              since: 7,
            },
          ],
        },
      }));
    });

    const policy = await updateBotPolicy(rpc, {
      botId: summary.id,
      autonomyLevel: "ask_everything",
    });
    expect(policy.bot.autonomyLevel).toBe("ask_everything");
    expect(await listBotInbox(rpc)).toEqual({
      environmentId: "env-local",
      revision: 9,
      localTasks: [
        {
          taskId: "task_0001",
          botId: summary.id,
          title: "Fix the login page",
          waitsFor: "review",
          since: 7,
        },
      ],
    });
  });

  it("opens and wakes the live preview of the Attempt that delivered a result", async () => {
    const expiresAt = 1_734_200_060_000;
    const attemptId = "attempt_0001";
    const ready = {
      ok: true,
      attemptId,
      title: "Live preview",
      state: "ready",
      grantToken: "grant_token_woken_1234567890",
      redeemPath: "/preview/redeem?grant=grant_token_woken_1234567890",
      previewOrigin: "http://127.0.0.1:45678",
      expiresAt,
    };
    const rpc = await serveTestRpc((server) => {
      server.handleUnary(LivePreviewService.method.openLivePreview, async (req) =>
        req.attemptId === attemptId && req.wake
          ? ready
          : { ok: false, reason: "asleep", note: "Environment idle" },
      );
      server.handleUnary(LivePreviewService.method.wakeLivePreview, async (req) =>
        req.attemptId === attemptId ? ready : { ok: false, reason: "unavailable", note: "" },
      );
    });
    const botId = "bot_123456abcdef";
    expect(await openLivePreview(rpc, { botId, attemptId })).toEqual({
      ok: false,
      reason: "asleep",
      note: "Environment idle",
    });
    expect(await wakeLivePreview(rpc, botId, attemptId)).toMatchObject({
      ok: true,
      attemptId,
      previewOrigin: "http://127.0.0.1:45678",
      redeemPath: "/preview/redeem?grant=grant_token_woken_1234567890",
    });
  });
});

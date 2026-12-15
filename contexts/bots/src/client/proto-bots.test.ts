import {
  BOT_CONVERSATION_VERSION_MISMATCH_DOMAIN_CODE,
  BOT_NOT_FOUND_DOMAIN_CODE,
  BotsService,
  createDaemonRpcServer,
  DaemonRpcError,
  MODEL_NOT_READY_DOMAIN_CODE,
  RUNTIME_UNAVAILABLE_DOMAIN_CODE,
  StatusCode,
} from "@sigo/daemon-protocol";
import { createMemoryCarrierPair, openLocalSession } from "@sigo/secure-channel";
import { describe, expect, it, vi } from "vitest";

import {
  answerDecisionCard,
  correctDelegatedAnswer,
  createBot,
  createBotTask,
  deleteBot,
  getBot,
  getBotDocument,
  getProofDiff,
  listBotInbox,
  listBots,
  listBotTasks,
  listDeliveryProofs,
  markBotRead,
  openLivePreview,
  replyDecisionCard,
  saveBotDocument,
  sendBotMessage,
  stopBotTurn,
  submitDeliveryProof,
  updateBot,
  updateBotPolicy,
  updateBotTask,
  wakeLivePreview,
  type BotApiTransport,
} from "../client.ts";
import {
  BOT_API_PATHS,
  BOT_CONVERSATION_PROTOCOL_VERSION,
  BOT_MODEL_NOT_READY_STATUS,
  createDefaultBotGuardrails,
} from "../contract.ts";
import { BotConversationError } from "./bot-conversation-protocol.ts";
import {
  createProtoBotTransport,
  mapProtoBotErrorToHttpReply,
  ProtoBotRpcError,
} from "./proto-bots.ts";

function makeProtoSummary(id = "bot_123456abcdef", name = "Nova", status = "active") {
  const now = 1_734_200_000_000;
  return {
    id,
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
    autonomyLevel: "routine_questions",
    guardrails: createDefaultBotGuardrails().map((rule) => ({
      id: rule.id,
      label: rule.label,
      description: rule.description,
      enabled: rule.enabled,
      nonDelegable: rule.nonDelegable,
      hasMaxDurationMs: rule.maxDurationMs !== undefined,
      maxDurationMs: rule.maxDurationMs ?? 0,
      pattern: rule.pattern ?? "",
    })),
  };
}

describe("createProtoBotTransport", () => {
  it("routes Bots CRUD and Materials through generated BotsService and delegates non-ported paths", async () => {
    const fallbackPost = vi.fn().mockResolvedValue({ ok: true });
    const fallback: BotApiTransport = {
      postJson: fallbackPost,
      openStream: vi.fn(),
    };

    const transport = createProtoBotTransport(() => {
      const [clientCarrier, serverCarrier] = createMemoryCarrierPair();
      void openLocalSession(serverCarrier, "responder").then((serverSession) => {
        const server = createDaemonRpcServer(serverSession);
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
              seq: 1,
              turnId: "",
              code: "created",
              text: "Just created · running on this computer",
              parts: [],
              createdAt: summary.createdAt,
              payloadJson: "",
            },
          ],
          documents: [
            {
              kind: "soul",
              fileName: "SOUL.md",
              content: `# ${req.name}\n`,
              updatedAt: summary.createdAt,
              updatedBy: "user",
            },
            {
              kind: "memory",
              fileName: "MEMORY.md",
              content: "# Memory\n\nNo saved notes yet.\n",
              updatedAt: summary.createdAt,
              updatedBy: "user",
            },
          ],
        }));
        server.handleUnary(BotsService.method.getBot, async (req) => {
          if (req.botId === "bot_missing00001") {
            throw new DaemonRpcError(
              StatusCode.NOT_FOUND,
              BOT_NOT_FOUND_DOMAIN_CODE,
              "Bot missing",
            );
          }
          if (req.protocolVersion !== BOT_CONVERSATION_PROTOCOL_VERSION) {
            throw new DaemonRpcError(
              StatusCode.FAILED_PRECONDITION,
              BOT_CONVERSATION_VERSION_MISMATCH_DOMAIN_CODE,
              "Mismatch",
            );
          }
          return {
            protocolVersion: BOT_CONVERSATION_PROTOCOL_VERSION,
            bot: summary,
            items: [],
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
          },
        }));
        server.handleUnary(BotsService.method.saveBotDocument, async (req) => ({
          document: {
            kind: req.kind,
            fileName: req.kind === "soul" ? "SOUL.md" : "MEMORY.md",
            content: req.content,
            updatedAt: summary.createdAt + 100,
            updatedBy: "user",
          },
          bot: summary,
        }));
      });

      return clientCarrier;
    }, fallback);

    const listed = await listBots(transport);
    expect(listed.environmentId).toBe("env-local");
    expect(listed.bots).toHaveLength(1);

    const created = await createBot(transport, {
      name: "Sentinel",
      preset: "blank",
      avatar: { seed: 2, tone: 2 },
    });
    expect(created.bot.name).toBe("Sentinel");
    expect(created.documents).toHaveLength(2);

    const fetched = await getBot(transport, "bot_123456abcdef");
    expect(fetched.bot.id).toBe("bot_123456abcdef");

    await expect(getBot(transport, "bot_missing00001")).rejects.toMatchObject({
      name: "BotConversationError",
      kind: "not_found",
    });

    const updated = await updateBot(transport, {
      botId: "bot_123456abcdef",
      action: "pause",
    });
    expect(updated.bot.status).toBe("paused");
    expect(updated.bot.pausedAt).not.toBeNull();

    const doc = await getBotDocument(transport, "bot_123456abcdef", "soul");
    expect(doc.document.fileName).toBe("SOUL.md");

    const saved = await saveBotDocument(transport, "bot_123456abcdef", "soul", "# Updated\n");
    expect(saved.document.content).toBe("# Updated\n");

    const deleted = await deleteBot(transport, "bot_123456abcdef");
    expect(deleted).toEqual({ deleted: true, botId: "bot_123456abcdef" });

    // Unknown / non-ported route delegates to fallback.
    await transport.postJson("/api/bots/unknown-route", {});
    expect(fallbackPost).toHaveBeenCalledWith("/api/bots/unknown-route", {}, undefined);
  });

  it("surfaces structured runtime_unavailable errors cleanly", async () => {
    const fallback: BotApiTransport = {
      postJson: vi.fn(),
      openStream: vi.fn(),
    };
    const transport = createProtoBotTransport(() => {
      const [clientCarrier, serverCarrier] = createMemoryCarrierPair();
      void openLocalSession(serverCarrier, "responder").then((serverSession) => {
        const server = createDaemonRpcServer(serverSession);
        server.handleUnary(BotsService.method.listBots, async () => {
          throw new DaemonRpcError(
            StatusCode.UNAVAILABLE,
            RUNTIME_UNAVAILABLE_DOMAIN_CODE,
            "Runtime unavailable",
          );
        });
      });
      return clientCarrier;
    }, fallback);

    await expect(listBots(transport)).rejects.toBeInstanceOf(ProtoBotRpcError);
    await expect(listBots(transport)).rejects.toMatchObject({
      domainCode: RUNTIME_UNAVAILABLE_DOMAIN_CODE,
      status: StatusCode.UNAVAILABLE,
    });
    expect(new BotConversationError("not_found").kind).toBe("not_found");
  });

  it("routes turn chat, stop, mark-read, decision cards, stream, and model_not_ready 412", async () => {
    const fallback: BotApiTransport = {
      postJson: vi.fn(),
      openStream: vi.fn(),
    };
    const now = 1_734_200_000_000;
    const summary = makeProtoSummary();
    const cardView = {
      id: "card_0001",
      botId: summary.id,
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

    const transport = createProtoBotTransport(() => {
      const [clientCarrier, serverCarrier] = createMemoryCarrierPair();
      void openLocalSession(serverCarrier, "responder").then((serverSession) => {
        const server = createDaemonRpcServer(serverSession);
        server.handleUnary(BotsService.method.sendBotMessage, async (req) => {
          if (req.text === "FAIL_412") {
            throw new DaemonRpcError(
              StatusCode.FAILED_PRECONDITION,
              MODEL_NOT_READY_DOMAIN_CODE,
              "No model configured",
              { model_readiness: JSON.stringify(readiness) },
            );
          }
          return {
            bot: summary,
            turnId: "turn_0001",
            userItem: {
              kind: "user_message",
              id: "item_u1",
              botId: req.botId,
              seq: 3,
              turnId: "turn_0001",
              code: "",
              text: req.text,
              parts: [],
              createdAt: now,
              payloadJson: JSON.stringify({
                kind: "user_message",
                id: "item_u1",
                botId: req.botId,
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
            seq: 4,
            turnId: "turn_0002",
            code: "",
            text: req.text,
            parts: [],
            createdAt: now,
            payloadJson: JSON.stringify({
              kind: "user_message",
              id: "item_u2",
              botId: req.botId,
              seq: 4,
              turnId: "turn_0002",
              text: req.text,
              createdAt: now,
            }),
          },
          routedToTerminal: false,
        }));
        server.handleServerStream(BotsService.method.streamBots, async function* () {
          yield {
            kind: "snapshot",
            revision: 4,
            eventJson: JSON.stringify({
              kind: "snapshot",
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
      return clientCarrier;
    }, fallback);

    const sent = await sendBotMessage(transport, {
      botId: summary.id,
      text: "Hello",
      operationId: "op_1",
    });
    expect(sent.turnId).toBe("turn_0001");
    expect(sent.userItem.kind).toBe("user_message");

    const refusalError = await sendBotMessage(transport, {
      botId: summary.id,
      text: "FAIL_412",
      operationId: "op_412",
    }).catch((err: unknown) => err);
    expect(refusalError).toBeInstanceOf(ProtoBotRpcError);
    const http = mapProtoBotErrorToHttpReply(refusalError);
    expect(http.status).toBe(BOT_MODEL_NOT_READY_STATUS);
    expect(http.body).toMatchObject({
      error: MODEL_NOT_READY_DOMAIN_CODE,
      modelReadiness: readiness,
    });

    const stopped = await stopBotTurn(transport, { botId: summary.id, turnId: "turn_0001" });
    expect(stopped).toEqual({ status: "stopped" });

    const marked = await markBotRead(transport, summary.id, 3);
    expect(marked.bot.id).toBe(summary.id);

    const answered = await answerDecisionCard(transport, {
      botId: summary.id,
      cardId: "card_0001",
      expectedVersion: 1,
      answer: { decision: "approve" },
    });
    expect(answered.ok).toBe(true);

    const replied = await replyDecisionCard(transport, {
      botId: summary.id,
      cardId: "card_0001",
      text: "Proceed",
      operationId: "op_reply",
    });
    expect(replied.routedToTerminal).toBe(false);

    const streamResp = await transport.openStream(BOT_API_PATHS.stream, {
      botId: summary.id,
      protocolVersion: BOT_CONVERSATION_PROTOCOL_VERSION,
    });
    expect(streamResp.status).toBe(200);
    const lines = (await streamResp.text())
      .trim()
      .split("\n")
      .map((line) => JSON.parse(line) as { kind: string });
    expect(lines.map((e) => e.kind)).toEqual(["snapshot", "heartbeat"]);
  });

  it("routes Bot Tasks, delegation correction, policy updates, and Bot Inbox through BotsService", async () => {
    const fallback: BotApiTransport = {
      postJson: vi.fn(),
      openStream: vi.fn(),
    };
    const now = 1_734_200_000_000;
    const summary = makeProtoSummary();
    const task = {
      id: "task_0001",
      botId: summary.id,
      number: 1,
      title: "Fix Safari click",
      source: "conversation",
      acceptanceCriteria: [{ id: "ac_1", text: "Opens modal", status: "pending" }],
      status: "in_progress",
      attemptCount: 1,
      retryCount: 0,
      maxRetries: 2,
      read: false,
      createdAt: now,
      updatedAt: now,
    };
    const delegated = {
      id: "del_0001",
      botId: summary.id,
      taskId: task.id,
      taskNumber: 1,
      runId: "run_0001",
      question: "Install vitest? (y/n)",
      answer: "yes",
      policyReason: "Routine engineering confirmation within autonomy policy.",
      corrected: true,
      correctionText: "Use workspace vitest",
      correctedAt: now + 10,
      createdAt: now,
    };
    const inboxEntry = {
      kind: "bot_task",
      environmentId: "env-local",
      botId: summary.id,
      botName: summary.name,
      botAvatar: { seed: 5, tone: 2 },
      taskId: task.id,
      taskNumber: 1,
      title: task.title,
      status: "in_progress",
      inboxGroup: "active",
      unread: true,
      since: now,
      updatedAt: now,
    };

    const transport = createProtoBotTransport(() => {
      const [clientCarrier, serverCarrier] = createMemoryCarrierPair();
      void openLocalSession(serverCarrier, "responder").then((serverSession) => {
        const server = createDaemonRpcServer(serverSession);
        server.handleUnary(BotsService.method.listBotTasks, async () => ({
          tasksJson: [JSON.stringify(task)],
          decisionCardsJson: [],
          delegatedAnswersJson: [JSON.stringify(delegated)],
        }));
        server.handleUnary(BotsService.method.createBotTask, async () => ({
          bot: summary,
          taskJson: JSON.stringify(task),
        }));
        server.handleUnary(BotsService.method.updateBotTask, async () => ({
          bot: summary,
          taskJson: JSON.stringify({ ...task, read: true }),
        }));
        server.handleUnary(BotsService.method.correctDelegatedAnswer, async () => ({
          bot: summary,
          delegatedAnswerJson: JSON.stringify(delegated),
          routedToTerminal: true,
        }));
        server.handleUnary(BotsService.method.updateBotPolicy, async (req) => ({
          bot: {
            ...summary,
            autonomyLevel: req.autonomyLevel || summary.autonomyLevel,
          },
        }));
        server.handleUnary(BotsService.method.getBotInbox, async () => ({
          environmentId: "env-local",
          revision: 9,
          entriesJson: [JSON.stringify(inboxEntry)],
        }));
      });
      return clientCarrier;
    }, fallback);

    const listed = await listBotTasks(transport, summary.id);
    expect(listed.tasks).toHaveLength(1);
    expect(listed.delegatedAnswers).toHaveLength(1);

    const created = await createBotTask(transport, {
      botId: summary.id,
      title: "Fix Safari click",
      acceptanceCriteria: ["Opens modal"],
    });
    expect(created.task.number).toBe(1);

    const updated = await updateBotTask(transport, {
      botId: summary.id,
      taskId: task.id,
      action: "mark_read",
    });
    expect(updated.task.read).toBe(true);

    const corrected = await correctDelegatedAnswer(transport, {
      botId: summary.id,
      delegatedAnswerId: delegated.id,
      correction: "Use workspace vitest",
    });
    expect(corrected.routedToTerminal).toBe(true);
    expect(corrected.delegatedAnswer.correctionText).toBe("Use workspace vitest");

    const policy = await updateBotPolicy(transport, {
      botId: summary.id,
      autonomyLevel: "ask_everything",
    });
    expect(policy.bot.autonomyLevel).toBe("ask_everything");

    const inbox = await listBotInbox(transport);
    expect(inbox.revision).toBe(9);
    expect(inbox.entries).toHaveLength(1);
    expect(inbox.entries[0]?.taskId).toBe(task.id);
  });

  it("routes Delivery Proof and Live Preview RPCs over BotsService protobuf", async () => {
    const fallback: BotApiTransport = {
      postJson: vi.fn(),
      openStream: vi.fn(),
    };
    const now = 1_734_200_000_000;
    const summary = makeProtoSummary();
    const task = {
      id: "task_0001",
      botId: summary.id,
      number: 1,
      title: "Fix Safari click",
      source: "conversation",
      acceptanceCriteria: [{ id: "ac_1", text: "Opens modal", status: "verified" }],
      status: "needs_you",
      attemptCount: 1,
      retryCount: 0,
      maxRetries: 2,
      read: false,
      createdAt: now,
      updatedAt: now,
    };
    const proof = {
      id: "proof_0001",
      botId: summary.id,
      taskId: task.id,
      taskNumber: 1,
      cardId: "card_0001",
      title: task.title,
      elapsedMs: 18 * 60_000,
      elapsedLabel: "18m elapsed",
      additions: 12,
      deletions: 3,
      summary: ["Use pointerup handler"],
      criteria: [{ id: "ac_1", text: "Opens modal", status: "verified" }],
      checks: ["Unit tests passed"],
      media: [],
      preview: {
        state: "ready",
        title: "Live preview · pay-41",
        targetUrl: "http://127.0.0.1:4123/pay",
      },
      files: [
        {
          path: "src/pay.tsx",
          status: "modified",
          add: 12,
          del: 3,
          diff: "@@ -1 +1 @@\n-a\n+b",
        },
      ],
      totalFiles: 1,
      createdAt: now,
      updatedAt: now,
    };
    const card = {
      id: "card_0001",
      botId: summary.id,
      kind: "delivery",
      status: "pending",
      version: 1,
      taskId: task.id,
      taskNumber: 1,
      payload: {
        proofId: proof.id,
        taskId: task.id,
        taskNumber: 1,
        title: task.title,
        summary: proof.summary,
        criteria: proof.criteria,
        checks: proof.checks,
        previewState: "ready",
        totalFiles: 1,
      },
      createdAt: now,
      updatedAt: now,
    };

    const transport = createProtoBotTransport(() => {
      const [clientCarrier, serverCarrier] = createMemoryCarrierPair();
      void openLocalSession(serverCarrier, "responder").then((serverSession) => {
        const server = createDaemonRpcServer(serverSession);
        server.handleUnary(BotsService.method.submitDeliveryProof, async () => ({
          proofJson: JSON.stringify(proof),
          cardJson: JSON.stringify(card),
          taskJson: JSON.stringify(task),
          bot: summary,
        }));
        server.handleUnary(BotsService.method.listDeliveryProofs, async () => ({
          proofsJson: [JSON.stringify(proof)],
        }));
        server.handleUnary(BotsService.method.getProofDiff, async () => ({
          proofId: proof.id,
          taskNumber: 1,
          title: proof.title,
          additions: 12,
          deletions: 3,
          totalFiles: 1,
          filesJson: [JSON.stringify(proof.files[0])],
        }));
        server.handleUnary(BotsService.method.openLivePreview, async (req) =>
          req.wake
            ? {
                ok: true,
                proofId: proof.id,
                title: "Live preview · pay-41",
                state: "ready",
                grantToken: "grant_token_1234567890abcdef",
                redeemPath: "/preview/redeem?grant=grant_token_1234567890abcdef",
                previewOrigin: "http://127.0.0.1:45678",
                expiresAt: now + 60_000,
              }
            : {
                ok: false,
                reason: "asleep",
                note: "Environment idle",
              },
        );
        server.handleUnary(BotsService.method.wakeLivePreview, async () => ({
          ok: true,
          proofId: proof.id,
          title: "Live preview · pay-41",
          state: "ready",
          grantToken: "grant_token_woken_1234567890",
          redeemPath: "/preview/redeem?grant=grant_token_woken_1234567890",
          previewOrigin: "http://127.0.0.1:45678",
          expiresAt: now + 60_000,
        }));
      });
      return clientCarrier;
    }, fallback);

    const submitted = await submitDeliveryProof(transport, {
      botId: summary.id,
      taskId: task.id,
      summary: ["Use pointerup handler"],
    });
    expect(submitted.proof.id).toBe(proof.id);
    expect(submitted.card.kind).toBe("delivery");

    const listed = await listDeliveryProofs(transport, summary.id, task.id);
    expect(listed.proofs).toHaveLength(1);
    expect(listed.proofs[0]?.id).toBe(proof.id);

    const diff = await getProofDiff(transport, {
      botId: summary.id,
      proofId: proof.id,
      filePath: "src/pay.tsx",
    });
    expect(diff.files).toHaveLength(1);
    expect(diff.additions).toBe(12);

    const asleep = await openLivePreview(transport, { botId: summary.id, proofId: proof.id });
    expect(asleep).toEqual({ ok: false, reason: "asleep", note: "Environment idle" });

    const woken = await wakeLivePreview(transport, summary.id, proof.id);
    expect(woken).toMatchObject({
      ok: true,
      previewOrigin: "http://127.0.0.1:45678",
      redeemPath: "/preview/redeem?grant=grant_token_woken_1234567890",
    });
  });
});

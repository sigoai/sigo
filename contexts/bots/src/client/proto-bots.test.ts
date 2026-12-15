import {
  BOT_CONVERSATION_VERSION_MISMATCH_DOMAIN_CODE,
  BOT_NOT_FOUND_DOMAIN_CODE,
  BotsService,
  createDaemonRpcServer,
  DaemonRpcError,
  RUNTIME_UNAVAILABLE_DOMAIN_CODE,
  StatusCode,
} from "@sigo/daemon-protocol";
import { createMemoryCarrierPair, openLocalSession } from "@sigo/secure-channel";
import { describe, expect, it, vi } from "vitest";

import {
  createBot,
  deleteBot,
  getBot,
  getBotDocument,
  listBots,
  saveBotDocument,
  updateBot,
  type BotApiTransport,
} from "../client.ts";
import { BOT_CONVERSATION_PROTOCOL_VERSION, createDefaultBotGuardrails } from "../contract.ts";
import { BotConversationError } from "./bot-conversation-protocol.ts";
import { createProtoBotTransport, ProtoBotRpcError } from "./proto-bots.ts";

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

    // Non-ported route delegates to fallback.
    await transport.postJson("/api/bots/inbox", {});
    expect(fallbackPost).toHaveBeenCalledWith("/api/bots/inbox", {}, undefined);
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
});

import { BOT_CONVERSATION_PROTOCOL_VERSION } from "@sigo/bots/contract";
import { BotsService } from "@sigo/daemon-protocol";
import { createFakeRpcClient, serveTestRpc } from "@sigo/daemon-protocol/testing";

const CREATED_AT = 1_734_200_000_000;

const bot = (id: string, name: string, environmentId = "env-local") => ({
  id,
  environmentId,
  name,
  preset: "blank",
  avatar: { seed: 5, tone: 2 },
  responsibility: "Keep builds green",
  runtime: "local",
  agentDriver: "claude-code",
  status: "active",
  createdAt: CREATED_AT,
  updatedAt: CREATED_AT,
  lastActivityAt: CREATED_AT,
  lastMessagePreview: "",
  lastMessageSeq: 0,
  readSeq: 0,
  unread: false,
  needsYouCount: 0,
  inProgressCount: 0,
  hasPausedAt: false,
  pausedAt: 0,
  soulUpdatedAt: CREATED_AT,
  soulUpdatedBy: "user",
  memoryUpdatedAt: CREATED_AT,
  memoryUpdatedBy: "user",
  memoryNoteCount: 0,
  autonomyLevel: "routine_questions",
  guardrails: [],
});

/** Host daemon double that creates any Bot as `bot_created00001` on `env-local`. */
export function serveCreateBot() {
  return serveTestRpc((server) => {
    server.handleUnary(BotsService.method.createBot, async (request) => ({
      bot: bot("bot_created00001", request.name),
      items: [],
      documents: [],
    }));
  });
}

/** Host daemon double with these Bots, by id. It stays online and leaves every other request open. */
export function serveBots(environmentId: string, names: Readonly<Record<string, string>>) {
  return createFakeRpcClient(
    ({ method, input }) => {
      if (method === "ListBots")
        return {
          environmentId,
          revision: 1,
          bots: Object.entries(names).map(([id, name]) => bot(id, name, environmentId)),
        };
      if (method === "GetBot") {
        const id = String(input["botId"]);
        return {
          protocolVersion: BOT_CONVERSATION_PROTOCOL_VERSION,
          bot: bot(id, names[id] ?? "", environmentId),
          items: [],
          documents: [],
        };
      }
      return new Promise(() => undefined);
    },
    // oxlint-disable-next-line require-yield -- an open stream without messages
    async function* ({ signal }) {
      await new Promise((resolve) => signal?.addEventListener("abort", resolve, { once: true }));
    },
  );
}

import { BotsService } from "@sigo/daemon-protocol";
import { serveTestRpc } from "@sigo/daemon-protocol/testing";

const CREATED_AT = 1_734_200_000_000;

/** Host daemon double that creates any Bot as `bot_created00001` on `env-local`. */
export function serveCreateBot() {
  return serveTestRpc((server) => {
    server.handleUnary(BotsService.method.createBot, async (request) => ({
      bot: {
        id: "bot_created00001",
        environmentId: "env-local",
        name: request.name,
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
      },
      items: [],
      documents: [],
    }));
  });
}

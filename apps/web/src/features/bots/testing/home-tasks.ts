import type { BotSummary, LocalTask } from "@sigo/bots/contract";
import type { LocalTaskCard } from "@sigo/bots/headless";
import { createFakeRpcClient } from "@sigo/daemon-protocol/testing";

import type { BotHomeLocalTasks } from "../bot-home-panel.tsx";

/** What Bot home gets of these Local Tasks. */
export function homeTasks(
  tasks: readonly LocalTask[] | undefined = [],
  cards: readonly LocalTaskCard[] = [],
  /** Without it the computer answers nothing. */
  reply: Parameters<typeof createFakeRpcClient>[0] = () => new Promise<unknown>(() => undefined),
): BotHomeLocalTasks {
  const rpc = createFakeRpcClient(reply);
  return {
    tasks,
    cards,
    failed: false,
    retry: () => undefined,
    target: {
      environmentId: "env_local",
      environmentKey: "local:env_local",
      rpc,
      snapshots: {
        readPresence: async () => null,
        readConversation: async () => null,
        readArchivePage: async () => null,
      },
    },
    place: { environmentId: "env_local", computer: "Studio", live: true },
  };
}

export const idleLivePreview = { busyAttemptId: undefined, open: () => undefined };

export const sampleBot: BotSummary = {
  id: "bot_iris",
  ownerConversationId: "bot_iris",
  environmentId: "env_local",
  name: "Iris",
  preset: "issue-to-pr",
  avatar: { seed: 1, tone: 1 },
  responsibility: "Turn issues into verified PRs",
  runtime: "local",
  agentDriver: "claude-code",
  status: "active",
  createdAt: 1_000,
  updatedAt: 2_000,
  lastActivityAt: 2_000,
  lastMessagePreview: "Ready for review",
  lastMessageSeq: 4,
  readSeq: 4,
  unread: false,
  needsYouCount: 1,
  inProgressCount: 1,
  pausedAt: null,
  soulUpdatedAt: 1_000,
  soulUpdatedBy: "user",
  memoryUpdatedAt: 1_500,
  memoryUpdatedBy: "bot",
  memoryNoteCount: 2,
  autonomyLevel: "answer_for_me",
  guardrails: [],
};

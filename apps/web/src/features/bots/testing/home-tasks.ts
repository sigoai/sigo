import type { LocalTask } from "@sigo/bots/contract";
import { createFakeRpcClient } from "@sigo/daemon-protocol/testing";

import type { BotHomeLocalTasks } from "../bot-home-panel.tsx";

/** What Bot home gets of these Local Tasks. */
export function homeTasks(
  tasks: readonly LocalTask[] | undefined = [],
  /** Without it the computer answers nothing. */
  reply: Parameters<typeof createFakeRpcClient>[0] = () => new Promise<unknown>(() => undefined),
): BotHomeLocalTasks {
  const rpc = createFakeRpcClient(reply);
  return {
    tasks,
    cards: [],
    answer: () => undefined,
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
    hasTerminal: () => true,
  };
}

export const idleLivePreview = { busyAttemptId: undefined, open: () => undefined };

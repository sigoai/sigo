import { createOutgoingMessages } from "@sigo/bots/client";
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
  const outgoing = createOutgoingMessages();
  return {
    tasks,
    cards: [],
    answer: () => undefined,
    failed: false,
    retry: () => undefined,
    target: {
      environmentId: "env_local",
      environmentKey: "local:env_local",
      outgoing: () => outgoing,
      rpc,
      snapshots: {
        readPresence: async () => null,
        readConversation: async () => null,
        readArchivePage: async () => null,
      },
    },
    place: {
      environmentId: "env_local",
      computer: "Studio",
      live: true,
      waitsFor: { kind: "computer" },
    },
  };
}

export const idleLivePreview = { busyAttemptId: undefined, open: () => undefined };

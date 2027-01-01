// Test helper for the Local Tasks part of the Bot conversation; never imported by production code.
import { createOutgoingMessages } from "@sigo/bots/client";
import { createFakeRpcClient } from "@sigo/daemon-protocol/testing";
import { vi } from "vitest";

import type { BotLocalTasks } from "../bots/use-bot-local-tasks.ts";

/** A Bot without Local Tasks. */
export function noLocalTasks(): BotLocalTasks {
  const outgoing = createOutgoingMessages();
  return {
    tasks: [],
    cards: [],
    loading: false,
    failed: false,
    retry: vi.fn(),
    answer: vi.fn(),
    outcomeOf: () => ({ state: "sending" }),
    hasTerminal: () => false,
    target: {
      environmentKey: "env",
      environmentId: "env",
      outgoing: () => outgoing,
      rpc: createFakeRpcClient(() => Promise.reject(new Error("offline"))),
      snapshots: {
        readPresence: () => Promise.reject(new Error("offline")),
        readConversation: () => Promise.reject(new Error("offline")),
        readArchivePage: () => Promise.reject(new Error("offline")),
      },
    },
  };
}

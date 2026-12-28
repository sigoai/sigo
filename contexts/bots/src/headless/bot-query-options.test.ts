import { createFakeRpcClient } from "@sigo/daemon-protocol/testing";
import { createTestQueryClient } from "@sigo/state/testing";
import { expect, test } from "vitest";

import {
  botCatalogQueryOptions,
  botQueryKeys,
  type BotCatalogRead,
  type BotEnvironmentTarget,
} from "./bot-query-options.ts";

const environmentKey = "transfer:computer_a";
const known = {
  environmentId: "computer_a",
  revision: 4,
  bots: [{ id: "bot_nova", name: "Nova" }],
  source: "live",
  queuedCount: 0,
  quotaExhausted: false,
} as unknown as BotCatalogRead;

const offline = (
  readPresence: BotEnvironmentTarget["snapshots"]["readPresence"],
): BotEnvironmentTarget => ({
  environmentId: "computer_a",
  environmentKey,
  name: "Studio",
  avoidWake: true,
  rpc: createFakeRpcClient(async () => ({})),
  snapshots: {
    readPresence,
    readConversation: async () => Promise.reject(new Error("no snapshot")),
    readArchivePage: async () => Promise.reject(new Error("no snapshot")),
  },
});

test.each([
  ["saved nothing", async () => null],
  [
    "saved what this device cannot open",
    async () => ({ queuedCount: 2, quotaExhausted: false, plaintext: null }),
  ],
  ["cannot be asked for its copy", async () => Promise.reject(new TypeError("offline"))],
])(
  "a computer that went offline and %s keeps the Bots that were on screen",
  async (_name, read) => {
    const queries = createTestQueryClient();
    queries.setQueryData([...botQueryKeys.list(environmentKey), "live"], known);
    const catalog = await queries.fetchQuery(botCatalogQueryOptions(offline(read), () => false));
    expect(catalog).toMatchObject({ source: "snapshot", bots: [{ id: "bot_nova" }] });
  },
);

test("a computer whose Bots nobody has seen here still says that they cannot be read", async () => {
  const queries = createTestQueryClient();
  await expect(
    queries.fetchQuery(
      botCatalogQueryOptions(
        offline(async () => Promise.reject(new TypeError("offline"))),
        () => false,
      ),
    ),
  ).rejects.toThrow("offline");
});

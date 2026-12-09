import { clearAccessQueries, createSigoQueryClient, remoteEnvironmentKey } from "@sigo/state/react";
import { expect, test } from "vitest";

import { botCleanup, botMutationScope } from "./bot-cache.ts";

test("Access cleanup resets Bot client state per closed Environment key", () => {
  const client = createSigoQueryClient();
  const closed = { origin: "https://bots.test", environmentId: "computer_a" };
  const open = { origin: "https://bots.test", environmentId: "computer_b" };
  const closedScope = botMutationScope(client, remoteEnvironmentKey(closed));
  const openScope = botMutationScope(client, remoteEnvironmentKey(open));

  clearAccessQueries(client, { kind: "environment", ...closed }, [], [botCleanup]);

  expect(closedScope()).toBe(false);
  expect(openScope()).toBe(true);
  client.clear();
});

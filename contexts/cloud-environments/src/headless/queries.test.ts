import { clearAccessQueries, createSigoQueryClient, queryKeys } from "@sigo/state/react";
import { expect, test } from "vitest";

import { cloudStatusCleanup } from "./queries.ts";

test("an Environment revoke erases only that Environment's cloud status", () => {
  const client = createSigoQueryClient();
  const scope = { origin: "https://cloud.test", environmentId: "cloud_a" };
  const statusKey = queryKeys.service(scope.origin, "cloud", "status", scope.environmentId);
  const siblingKey = queryKeys.service(scope.origin, "cloud", "status", "cloud_b");
  const usageKey = queryKeys.service(scope.origin, "cloud", "usage");
  const otherServiceKey = queryKeys.service("https://other.test", "cloud", "status", "cloud_a");
  for (const key of [statusKey, siblingKey, usageKey, otherServiceKey])
    client.setQueryData(key, {});

  clearAccessQueries(client, { kind: "environment", ...scope }, [], [cloudStatusCleanup], true);
  expect(client.getQueryData(statusKey)).toBeDefined();

  clearAccessQueries(client, { kind: "environment", ...scope }, [], [cloudStatusCleanup]);
  expect(client.getQueryData(statusKey)).toBeUndefined();
  expect(client.getQueryData(siblingKey)).toBeDefined();
  expect(client.getQueryData(usageKey)).toBeDefined();
  expect(client.getQueryData(otherServiceKey)).toBeDefined();
  client.clear();
});

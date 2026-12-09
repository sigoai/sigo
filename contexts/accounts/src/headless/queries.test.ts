import { createSigoQueryClient, clearAccessQueries } from "@sigo/state/react";
import { expect, test } from "vitest";

import { accountQueryKeys, accountSessionCleanup } from "./queries.ts";

test("a Service clear keeps the Account session and publishes signed out", async () => {
  const client = createSigoQueryClient();
  const origin = "https://retired.test";
  const sessionKey = accountQueryKeys.session(origin);
  const result = Promise.withResolvers<{ name: string }>();
  const old = client.fetchQuery({ queryKey: sessionKey, queryFn: () => result.promise });
  client.setQueryData(accountQueryKeys.environments(origin), { environments: [] });

  clearAccessQueries(client, { kind: "service", origin }, [], [accountSessionCleanup]);
  result.resolve({ name: "Previous Account" });

  expect(await old).toBeNull();
  expect(client.getQueryData(sessionKey)).toBeNull();
  expect(client.getQueryCache().find({ queryKey: sessionKey, exact: true })).toBeDefined();
  expect(client.getQueryData(accountQueryKeys.environments(origin))).toBeUndefined();
  client.clear();
});

test("a stale-only clear leaves the Account session untouched", () => {
  const client = createSigoQueryClient();
  const origin = "https://stale.test";
  const scope = { kind: "service", origin } as const;
  const sessionKey = accountQueryKeys.session(origin);
  const session = { name: "Current Account" };
  client.setQueryData(sessionKey, session);

  expect(accountSessionCleanup.keep?.(sessionKey, scope, true)).toBe(true);
  accountSessionCleanup.onKept?.(client, scope, true);

  expect(client.getQueryData(sessionKey)).toBe(session);
  expect(
    accountSessionCleanup.keep?.(accountQueryKeys.session("https://other.test"), scope, false),
  ).toBe(false);
  client.clear();
});

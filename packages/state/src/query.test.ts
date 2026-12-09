import { onlineManager } from "@tanstack/react-query";
import { expect, it, vi } from "vitest";

import {
  clearAccessQueries,
  createAccessScopeCoordinator,
  createQueryScopeRegistry,
  createSigoQueryClient,
  queryKeys,
} from "./react.ts";

it("retries transient reads twice and immediately rejects deterministic failures", async () => {
  vi.useFakeTimers();
  try {
    const client = createSigoQueryClient();
    const denied = Object.assign(new Error("Denied"), { status: 403 });
    const unavailable = Object.assign(new Error("Unavailable"), { status: 503 });
    const deniedRequest = vi.fn().mockRejectedValue(denied);
    const unavailableRequest = vi.fn().mockRejectedValue(unavailable);
    await expect(client.fetchQuery({ queryKey: ["denied"], queryFn: deniedRequest })).rejects.toBe(
      denied,
    );
    expect(deniedRequest).toHaveBeenCalledTimes(1);
    await Promise.all([
      expect(
        client.fetchQuery({ queryKey: ["unavailable"], queryFn: unavailableRequest }),
      ).rejects.toBe(unavailable),
      vi.runAllTimersAsync(),
    ]);
    expect(unavailableRequest).toHaveBeenCalledTimes(3);
    client.clear();
  } finally {
    vi.useRealTimers();
  }
});

it("dispatches an offline mutation once and never replays it on reconnect", async () => {
  const client = createSigoQueryClient();
  const online = onlineManager.isOnline();
  const failed = new TypeError("Failed to fetch");
  const send = vi.fn().mockRejectedValue(failed);
  client.mount();
  onlineManager.setOnline(false);
  try {
    const mutation = client.getMutationCache().build(client, {
      mutationKey: ["environment", "computer", "terminal-input"],
      mutationFn: send,
      networkMode: "online",
      retry: 3,
      retryDelay: 0,
    });
    await expect(mutation.execute(undefined)).rejects.toBe(failed);
    onlineManager.setOnline(true);
    await client.resumePausedMutations();
    expect(send).toHaveBeenCalledTimes(1);
  } finally {
    onlineManager.setOnline(online);
    client.unmount();
    client.clear();
  }
});

it("clears a Service and its linked Environment while preserving other query scopes", () => {
  const client = createSigoQueryClient();
  const registry = createQueryScopeRegistry(client);
  const service = "https://example.test";
  const linked = queryKeys.environment("linked");
  const unrelated = queryKeys.environment("unrelated");
  registry.linkEnvironment(service, "linked");
  const dispose = vi.fn();
  registry.register(linked, dispose);
  client.setQueryData(queryKeys.service(service, "account"), 1);
  client.setQueryData(queryKeys.environment("linked", "bots"), 2);
  client.setQueryData(queryKeys.environment("unrelated", "bots"), 3);
  registry.clear(queryKeys.service(service));
  expect(dispose).toHaveBeenCalledTimes(1);
  expect(client.getQueriesData({ queryKey: linked })).toEqual([]);
  expect(client.getQueriesData({ queryKey: queryKeys.service(service) })).toEqual([]);
  expect(client.getQueriesData({ queryKey: unrelated })).toEqual([
    [["environment", "unrelated", "bots"], 3],
  ]);
  client.clear();
});

it("fences retired publications until exact durable erasure succeeds", async () => {
  const client = createSigoQueryClient();
  const first = { origin: "https://first.test", environmentId: "computer" };
  const second = { origin: "https://first.test:8443", environmentId: "computer" };
  const failed = new Error("Storage unavailable");
  const erase = vi.fn().mockRejectedValueOnce(failed).mockResolvedValue(undefined);
  const coordinator = createAccessScopeCoordinator(erase);
  const firstKey = queryKeys.environment(`browser:${first.origin}:computer`, "bots");
  const secondKey = queryKeys.environment(`browser:${second.origin}:computer`, "bots");
  const localKey = queryKeys.environment("local:computer", "bots");
  const remoteData = { name: "Sibling" };
  const localData = { name: "Local" };
  client.setQueryData(firstKey, { name: "Victim" });
  client.setQueryData(secondKey, remoteData);
  client.setQueryData(localKey, localData);
  coordinator.listen((scope, affected) => {
    clearAccessQueries(client, scope, affected, {
      prefix: `browser:${scope.origin}:`,
      separator: ":",
      resetEnvironment: vi.fn(),
    });
  });
  const lease = coordinator.lease(first);
  const sibling = coordinator.lease(second);
  const publication = Promise.withResolvers<void>();
  const write = coordinator.run(lease, () => publication.promise);
  const dispose = vi.fn();
  coordinator.track(lease, dispose);
  const clear = coordinator.clearService(first.origin);
  expect(lease.signal.aborted).toBe(true);
  expect(coordinator.lease(first).signal.aborted).toBe(true);
  expect(sibling.signal.aborted).toBe(false);
  expect(dispose).toHaveBeenCalledTimes(1);
  expect(client.getQueryData(firstKey)).toBeUndefined();
  expect(client.getQueryData(secondKey)).toBe(remoteData);
  expect(client.getQueryData(localKey)).toBe(localData);
  expect(await coordinator.run(lease, vi.fn())).toBeUndefined();
  expect(erase).not.toHaveBeenCalled();
  publication.resolve();
  await write;
  await expect(clear).rejects.toThrow("Storage unavailable");
  expect(coordinator.lease(first).signal.aborted).toBe(true);
  await coordinator.authorizeService(first.origin);
  expect(coordinator.lease(first).signal.aborted).toBe(false);
  expect(lease.signal.aborted).toBe(true);
  expect(erase.mock.calls).toEqual([
    [{ kind: "service", origin: first.origin }],
    [{ kind: "service", origin: first.origin }],
  ]);
  client.clear();
});

it("drains an Environment clear already in flight before erasing its Service", async () => {
  const scope = { origin: "https://overlap.test", environmentId: "computer" };
  const erase = vi.fn(async () => {});
  const coordinator = createAccessScopeCoordinator(erase);
  const lease = coordinator.lease(scope);
  const entered = Promise.withResolvers<void>();
  const release = Promise.withResolvers<void>();

  const write = coordinator.run(lease, () => {
    entered.resolve();
    return release.promise;
  });
  await entered.promise;
  const environment = coordinator.clearEnvironment(scope);
  const service = coordinator.clearService(scope.origin);
  await Promise.resolve();
  await Promise.resolve();
  expect(erase).not.toHaveBeenCalled();
  release.resolve();
  await Promise.all([write, environment, service]);
  expect(erase.mock.calls).toHaveLength(2);
});

it("cancels a pending Account session result before publishing signed out", async () => {
  const client = createSigoQueryClient();
  const origin = "https://retired.test";
  const sessionKey = queryKeys.service(origin, "accounts", "session");
  const result = Promise.withResolvers<{ name: string }>();
  const old = client.fetchQuery({ queryKey: sessionKey, queryFn: () => result.promise });
  clearAccessQueries(client, { kind: "service", origin }, [], {
    prefix: `browser:${origin}:`,
    separator: ":",
    resetEnvironment: vi.fn(),
  });
  result.resolve({ name: "Previous Account" });
  expect(await old).toBeNull();
  expect(client.getQueryData(sessionKey)).toBeNull();
});

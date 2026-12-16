import { onlineManager } from "@tanstack/react-query";
import { expect, it, vi } from "vitest";

import {
  clearAccessQueries,
  createAccessScopeCoordinator,
  createSigoQueryClient,
  queryKeys,
  remoteEnvironmentKey,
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

it("retries a daemon RPC deadline but not other daemon RPC failures", async () => {
  vi.useFakeTimers();
  try {
    const client = createSigoQueryClient();
    const rpcError = (status: number) =>
      Object.assign(new Error("RPC failed"), { name: "DaemonRpcError", status });
    const expired = vi.fn().mockRejectedValue(rpcError(4));
    const denied = vi.fn().mockRejectedValue(rpcError(7));
    await Promise.all([
      expect(client.fetchQuery({ queryKey: ["expired"], queryFn: expired })).rejects.toThrow(
        "RPC failed",
      ),
      expect(client.fetchQuery({ queryKey: ["denied"], queryFn: denied })).rejects.toThrow(
        "RPC failed",
      ),
      vi.runAllTimersAsync(),
    ]);
    expect(expired).toHaveBeenCalledTimes(3);
    expect(denied).toHaveBeenCalledTimes(1);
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

it("fences retired publications until exact durable erasure succeeds", async () => {
  const client = createSigoQueryClient();
  const first = { origin: "https://first.test", environmentId: "computer" };
  const second = { origin: "https://first.test:8443", environmentId: "computer" };
  const failed = new Error("Storage unavailable");
  const erase = vi.fn().mockRejectedValueOnce(failed).mockResolvedValue(undefined);
  const coordinator = createAccessScopeCoordinator(erase);
  const firstKey = queryKeys.environment(remoteEnvironmentKey(first), "bots");
  const secondKey = queryKeys.environment(remoteEnvironmentKey(second), "bots");
  const localKey = queryKeys.environment("local:computer", "bots");
  const remoteData = { name: "Sibling" };
  const localData = { name: "Local" };
  client.setQueryData(firstKey, { name: "Victim" });
  client.setQueryData(secondKey, remoteData);
  client.setQueryData(localKey, localData);
  coordinator.listen((scope, affected) => {
    clearAccessQueries(client, scope, affected, []);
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
    [{ kind: "service", origin: first.origin }, [first]],
    [{ kind: "service", origin: first.origin }, [first]],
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

it("erases participant-owned keys and resets each closed Environment", () => {
  const client = createSigoQueryClient();
  const scope = { origin: "https://owned.test", environmentId: "computer" };
  const environmentKey = remoteEnvironmentKey(scope);
  const ownedKey = queryKeys.service(scope.origin, "owned", scope.environmentId);
  const siblingKey = queryKeys.service(scope.origin, "owned", "other");
  const resetEnvironment = vi.fn();
  const participant = {
    owns: (key: readonly unknown[]) => key[2] === "owned" && key[3] === scope.environmentId,
    resetEnvironment,
  };
  client.setQueryData(ownedKey, "Owned");
  client.setQueryData(siblingKey, "Sibling");
  client.setQueryData(queryKeys.environment(environmentKey, "data"), "Environment");

  clearAccessQueries(client, { kind: "environment", ...scope }, [], [participant], true);
  expect(client.getQueryData(ownedKey)).toBe("Owned");
  expect(resetEnvironment).not.toHaveBeenCalled();

  clearAccessQueries(client, { kind: "environment", ...scope }, [], [participant]);
  expect(client.getQueryData(ownedKey)).toBeUndefined();
  expect(client.getQueryData(siblingKey)).toBe("Sibling");
  expect(client.getQueryData(queryKeys.environment(environmentKey, "data"))).toBeUndefined();
  expect(resetEnvironment.mock.calls).toEqual([[client, environmentKey]]);
  client.clear();
});

it("keeps participant keys on a Service clear and lets the participant replace them", () => {
  const client = createSigoQueryClient();
  const origin = "https://kept.test";
  const scope = { kind: "service", origin } as const;
  const keptKey = queryKeys.service(origin, "kept");
  const removedKey = queryKeys.service(origin, "removed");
  const onKept = vi.fn((target: typeof client) => target.setQueryData(keptKey, "Replaced"));
  const participant = { keep: (key: readonly unknown[]) => key[2] === "kept", onKept };
  client.setQueryData(keptKey, "Kept");
  client.setQueryData(removedKey, "Removed");

  clearAccessQueries(client, scope, [], [participant]);

  expect(client.getQueryData(keptKey)).toBe("Replaced");
  expect(client.getQueryData(removedKey)).toBeUndefined();
  expect(onKept).toHaveBeenCalledWith(client, scope, false);
  client.clear();
});

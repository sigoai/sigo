import { onlineManager } from "@tanstack/react-query";
import { expect, it, vi } from "vitest";

import { createQueryScopeRegistry, createSigoQueryClient, queryKeys } from "./react.ts";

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

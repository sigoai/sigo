import type { BotSummary } from "@sigo/bots/contract";
import { useOwnerAsks } from "@sigo/bots/headless";
import { createFakeRpcClient } from "@sigo/daemon-protocol/testing";
import { createTestQueryClient } from "@sigo/state/testing";
import { QueryClientProvider } from "@tanstack/react-query";
import { renderHook, waitFor } from "@testing-library/react";
import { expect, test } from "vitest";

type Input = Parameters<typeof useOwnerAsks>;

const iris = (needsYouCount: number) => ({ id: "bot_iris00000001", needsYouCount }) as BotSummary;

/** One computer with the Bot Iris, none of whose Tasks waits, and the calls that it got. */
function show(source: "live" | "snapshot", needsYouCount: number) {
  const calls: string[] = [];
  const rpc = createFakeRpcClient(
    ({ method }) => {
      calls.push(method);
      if (method === "ListLocalTasks") return { tasks: [] };
      return new Promise(() => undefined);
    },
    async function* () {
      yield* [];
    },
  );
  const target = { environmentId: "mac", environmentKey: "mac", rpc, avoidWake: false };
  const catalog = { data: { source, bots: [iris(needsYouCount)] } };
  const queries = { catalogs: [catalog], localTasks: [] } as unknown as Input[1];
  const queryClient = createTestQueryClient();
  const hook = renderHook(() => useOwnerAsks([target as unknown as Input[0][number]], queries), {
    wrapper: ({ children }) => (
      <QueryClientProvider client={queryClient}>{children}</QueryClientProvider>
    ),
  });
  return { calls, hook };
}

test("a Bot that asks something itself is read for its cards, after its Tasks explain nothing", async () => {
  const { calls } = show("live", 1);
  await waitFor(() => expect(calls).toEqual(["ListLocalTasks", "GetBot"]));
});

test.each([
  ["a Bot that asks nothing", "live", 0],
  ["a computer that only left a snapshot", "snapshot", 1],
] as const)("%s is asked for nothing and counts for nothing", async (_, source, count) => {
  const { calls, hook } = show(source, count);
  await new Promise((resolve) => setTimeout(resolve, 20));
  expect(calls).toEqual([]);
  expect(hook.result.current).toEqual([]);
});

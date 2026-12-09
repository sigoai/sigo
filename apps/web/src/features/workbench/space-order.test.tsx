import { createTestQueryClient } from "@sigo/state/testing";
import { QueryClientProvider } from "@tanstack/react-query";
import { act, renderHook, waitFor } from "@testing-library/react";
import { HTTPError } from "ky";
import type { ReactNode } from "react";
import { afterEach, expect, test, vi } from "vitest";

import type { EnvironmentClient } from "../environment/environment-api.ts";
import { useSpaceOrdering } from "./space-order.ts";

// SIGO-198 review: retry the same version with backoff after writeback failure, and skip writing on frames with unknown locations.

const posts = vi.hoisted(() => [] as { version: number; order: string[] }[]);

vi.mock("../environment/environment-api.ts", async (original) => ({
  ...(await original<typeof import("../environment/environment-api.ts")>()),
  workbenchProof: async (client: { api: unknown }) => ({
    proof: {},
    lease: { client, api: client.api, session: undefined },
  }),
}));

function client(
  failure: "none" | "once" | "always" = "none",
  error: unknown = new Error("offline"),
) {
  let failed = false;
  return {
    target: { via: "local", environmentId: "env" },
    api: {
      post: (
        _path: string,
        { json }: { json: { version: number; intent: { order: string[] } } },
      ) => {
        posts.push({ version: json.version, order: json.intent.order });
        if (failure === "always" || (failure === "once" && !failed)) {
          failed = true;
          if (error instanceof Error) throw error;
        }
        return {
          json: async () => ({
            snapshot: {
              version: json.version + 1,
              value: {
                spaces: [
                  { id: "sp-b", name: "b", tabs: [] },
                  { id: "sp-a", name: "a", tabs: [] },
                ],
              },
            },
            obsolete: false,
          }),
        };
      },
    },
  } as unknown as EnvironmentClient;
}

const targets = [
  {
    coreId: "core-1",
    version: 1,
    current: ["sp-a", "sp-b"],
    order: ["sp-b", "sp-a"],
    complete: true,
    reachable: true,
  },
];

afterEach(() => {
  posts.length = 0;
});

function makeWrapper() {
  const query = createTestQueryClient();
  return function Wrapper({ children }: { children: ReactNode }) {
    return <QueryClientProvider client={query}>{children}</QueryClientProvider>;
  };
}

/** Advance backoff with fake timers: retry intervals are deterministic steps rather than waiting 2s in real time. */
async function advance(ms: number) {
  await act(async () => {
    await vi.advanceTimersByTimeAsync(ms);
  });
}

test("写回失败后同一版本会退避重试一次，成功后不再连续重发", async () => {
  vi.useFakeTimers();
  try {
    const environment = client("once");
    const { unmount } = renderHook(() => useSpaceOrdering(environment, targets), {
      wrapper: makeWrapper(),
    });
    await advance(0);
    expect(posts).toHaveLength(1);
    await advance(2000);
    expect(posts).toHaveLength(2);
    expect(posts[0]).toEqual({ version: 1, order: ["sp-b", "sp-a"] });
    expect(posts[1]).toEqual({ version: 1, order: ["sp-b", "sp-a"] });
    // Do not resend the same version and order after success.
    await advance(20_000);
    expect(posts).toHaveLength(2);
    unmount();
  } finally {
    vi.useRealTimers();
  }
});

test("不可达目标不写回（SIGO-195 review A6）", async () => {
  const environment = client();
  const { unmount } = renderHook(
    () => useSpaceOrdering(environment, [{ ...targets[0]!, reachable: false }]),
    { wrapper: makeWrapper() },
  );
  await new Promise((done) => setTimeout(done, 300));
  expect(posts).toHaveLength(0);
  unmount();
});

test("永久 4xx 记该版本放弃，不再重试（SIGO-195 review A6）", async () => {
  const denied = new HTTPError(
    new Response(null, { status: 403 }),
    new Request("http://local/api/layout/edit"),
    {} as never,
  );
  vi.useFakeTimers();
  try {
    const environment = client("always", denied);
    const { unmount } = renderHook(() => useSpaceOrdering(environment, targets), {
      wrapper: makeWrapper(),
    });
    await advance(0);
    expect(posts).toHaveLength(1);
    await advance(20_000);
    expect(posts).toHaveLength(1);
    unmount();
  } finally {
    vi.useRealTimers();
  }
});

test("持续可重试失败有上限，不会每 2 秒无限重试（SIGO-195 review A6）", async () => {
  vi.useFakeTimers();
  try {
    const environment = client("always");
    const { unmount } = renderHook(() => useSpaceOrdering(environment, targets), {
      wrapper: makeWrapper(),
    });
    // Initial attempt + 5 backoff retries before giving up.
    for (let index = 0; index < 6; index++) {
      await act(async () => {
        await vi.advanceTimersByTimeAsync(2000);
      });
    }
    expect(posts.length).toBeGreaterThan(1);
    expect(posts.length).toBeLessThanOrEqual(5);
    const settled = posts.length;
    await act(async () => {
      await vi.advanceTimersByTimeAsync(20_000);
    });
    expect(posts).toHaveLength(settled);
    unmount();
  } finally {
    vi.useRealTimers();
  }
});

test("落点未知时本帧不写，恢复后同一版本重新写（SIGO-198 review J4/J6）", async () => {
  const environment = client("none");
  const target = targets[0]!;
  const { rerender, unmount } = renderHook(
    ({ complete }: { complete: boolean }) =>
      useSpaceOrdering(environment, [{ ...target, complete }]),
    { wrapper: makeWrapper(), initialProps: { complete: false } },
  );
  await new Promise((done) => setTimeout(done, 200));
  expect(posts).toHaveLength(0);
  // Once locations recover (pending cleared), the same version and order are written back again.
  rerender({ complete: true });
  await waitFor(() => expect(posts).toHaveLength(1));
  expect(posts[0]).toEqual({ version: 1, order: ["sp-b", "sp-a"] });
  unmount();
});

test("stops cross-client ping-pong when another client reverts order on newer versions, until target order changes", async () => {
  const environment = client("none");
  const base = targets[0]!;
  const { rerender, unmount } = renderHook(
    ({
      version,
      current,
      order,
    }: {
      version: number;
      current: readonly string[];
      order: readonly string[];
    }) => useSpaceOrdering(environment, [{ ...base, version, current, order }]),
    {
      wrapper: makeWrapper(),
      initialProps: {
        version: 1,
        current: ["sp-a", "sp-b"] as readonly string[],
        order: ["sp-b", "sp-a"] as readonly string[],
      },
    },
  );
  await waitFor(() => expect(posts).toHaveLength(1));
  expect(posts[0]).toEqual({ version: 1, order: ["sp-b", "sp-a"] });

  // Simulate Herdr.app immediately pushing newer document versions with its own preferred order while Sigo's target order is unchanged.
  rerender({ version: 3, current: ["sp-a", "sp-b"], order: ["sp-b", "sp-a"] });
  rerender({ version: 5, current: ["sp-a", "sp-b"], order: ["sp-b", "sp-a"] });
  await new Promise((done) => setTimeout(done, 200));
  expect(posts).toHaveLength(1);

  // Once a new Project or checkout move genuinely changes the target grouped order, Sigo writes the new order once.
  rerender({
    version: 6,
    current: ["sp-a", "sp-b", "sp-c"],
    order: ["sp-b", "sp-c", "sp-a"],
  });
  await waitFor(() => expect(posts).toHaveLength(2));
  expect(posts[1]).toEqual({ version: 6, order: ["sp-b", "sp-c", "sp-a"] });
  unmount();
});

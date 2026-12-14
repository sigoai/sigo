import type { LayoutIntent } from "@sigo/layout/contract";
import { createTestQueryClient } from "@sigo/state/testing";
import { QueryClientProvider } from "@tanstack/react-query";
import { act, renderHook, waitFor } from "@testing-library/react";
import ky from "ky";
import { useState, type ReactNode } from "react";
import { afterEach, expect, test, vi } from "vitest";

import type { EnvironmentClient } from "../environment/environment-api.ts";
import {
  layoutQuery,
  EndTargetChanged,
  LayoutPreviewChanged,
  LayoutWriteOutcomeUnknown,
  LayoutWriteUnsent,
  mergeLayoutView,
  parseLayoutView,
  useLayout,
  useLayoutLive,
  useLayoutLiveBatch,
  useLayoutPushAvailable,
} from "./layout-api.ts";
import { createWorkbenchStores, WorkbenchStoresProvider } from "./workbench-stores.tsx";
const requests = vi.hoisted(
  () =>
    [] as {
      coreId: unknown;
    }[],
);
vi.mock("../environment/environment-api.ts", async (original) => ({
  ...(await original<typeof import("../environment/environment-api.ts")>()),
  workbenchProof: async (client: { api: unknown }) => ({
    proof: {},
    lease: {
      client,
      api: client.api,
      session: undefined,
    },
  }),
}));
const computer = {
  target: {
    via: "local",
    environmentId: "env",
  },
  api: {
    post: (
      _path: string,
      {
        json,
      }: {
        json: {
          coreId: unknown;
        };
      },
    ) => {
      requests.push({
        coreId: json.coreId,
      });
      return {
        json: async () => ({
          version: 1,
          value: {
            spaces: [],
          },
        }),
      };
    },
  },
} as unknown as EnvironmentClient;
afterEach(() => {
  requests.length = 0;
});
function WorkbenchFixture({ children }: { children: ReactNode }) {
  const [stores] = useState(createWorkbenchStores);
  return <WorkbenchStoresProvider stores={stores}>{children}</WorkbenchStoresProvider>;
}
function wrapper({ children }: { children: ReactNode }) {
  const client = createTestQueryClient();
  return (
    <QueryClientProvider client={client}>
      <WorkbenchFixture>{children}</WorkbenchFixture>
    </QueryClientProvider>
  );
}
test.each([
  {
    name: "确认结束 A 遇布局冲突且同一窗格换成 B",
    submission: {
      intent: {
        kind: "close-pane",
        spaceId: "sp-a",
        tabId: "tb-a",
        paneId: "pane-a",
        disposition: "end",
      },
    },
    issue: EndTargetChanged,
  },
  {
    name: "确认调整草稿遇布局版本冲突",
    submission: {
      preview: true,
      intent: {
        kind: "move-tab",
        spaceId: "sp-a",
        tabId: "tb-a",
        index: 1,
      },
    },
    issue: LayoutPreviewChanged,
  },
] satisfies {
  name: string;
  submission: {
    intent: LayoutIntent;
    preview?: true;
  };
  issue: new () => Error;
}[])("$name：只发送一次，更新布局并要求重新确认", async ({ submission, issue }) => {
  const snapshot = (version: number, terminal: string) => ({
    version,
    value: {
      spaces: [
        {
          id: "sp-a",
          tabs: [
            {
              id: "tb-a",
              root: {
                id: "pane-a",
                type: "block",
                content: {
                  terminal,
                },
              },
            },
          ],
        },
      ],
    },
  });
  let current = snapshot(1, "t1");
  const edits: unknown[] = [];
  const target = {
    target: {
      via: "local",
      environmentId: "env-conflict",
    },
    api: {
      post: (
        path: string,
        options: {
          json: unknown;
        },
      ) => {
        if (path !== "/api/layout/edit")
          return {
            json: async () => current,
          };
        edits.push(options.json);
        current = snapshot(2, "t2");
        return ky.post("http://localhost/conflict", {
          retry: 0,
          fetch: async () =>
            new Response(JSON.stringify(current), {
              status: 409,
              headers: {
                "Content-Type": "application/json",
              },
            }),
        });
      },
    },
  } as unknown as EnvironmentClient;
  const { result } = renderHook(() => useLayout(target, "core-1"), {
    wrapper,
  });
  await waitFor(() => expect(result.current.layout.data?.version).toBe(1));
  let error: unknown;
  await act(async () => {
    try {
      await result.current.edit.mutateAsync({
        version: 1,
        ...submission,
      });
    } catch (caught) {
      error = caught;
    }
  });
  expect(error).toBeInstanceOf(issue);
  expect(edits).toHaveLength(1);
  await waitFor(() => expect(result.current.layout.data).toMatchObject(snapshot(2, "t2")));
});
function layoutTopicFrames(layouts: Record<string, unknown>): string {
  const cursor = {
    generation: crypto.randomUUID(),
    seq: 1,
  };
  return (
    [
      {
        kind: "snapshot",
        cursor,
        value: layouts,
      },
      {
        kind: "caught-up",
        cursor,
      },
    ]
      .map((frame) => JSON.stringify(frame))
      .join("\n") + "\n"
  );
}
test("有 core 时读布局", async () => {
  const { result } = renderHook(() => useLayout(computer, "core-1"), {
    wrapper,
  });
  await waitFor(() => expect(result.current.layout.data?.version).toBe(1));
  expect(requests).toEqual([
    {
      coreId: "core-1",
    },
  ]);
});
test("没有 core 或电脑时不请求", async () => {
  const empty = renderHook(() => useLayout(computer, ""), {
    wrapper,
  });
  const noComputer = renderHook(() => useLayout(undefined, "core-1"), {
    wrapper,
  });
  // Control group: at the same time the query with a core already sent a request, while the two with empty coreId sent none.
  const control = renderHook(() => useLayout(computer, "core-2"), {
    wrapper,
  });
  await waitFor(() => expect(control.result.current.layout.data?.version).toBe(1));
  expect(requests).toEqual([
    {
      coreId: "core-2",
    },
  ]);
  expect(empty.result.current.layout.fetchStatus).toBe("idle");
  expect(noComputer.result.current.layout.fetchStatus).toBe("idle");
});
test("电脑离线或机器断线时布局查询不轮询，恢复后重新读（SIGO-195 review A5）", async () => {
  const query = renderHook(
    ({ enabled }: { enabled: boolean }) => useLayout(computer, "core-1", enabled),
    {
      wrapper,
      initialProps: {
        enabled: false,
      },
    },
  );
  await new Promise((done) => setTimeout(done, 50));
  expect(requests).toHaveLength(0);
  expect(query.result.current.layout.fetchStatus).toBe("idle");
  // Immediately starts reading via the same query once back online (enabled becomes true).
  query.rerender({
    enabled: true,
  });
  await waitFor(() => expect(query.result.current.layout.data?.version).toBe(1));
  expect(requests).toEqual([
    {
      coreId: "core-1",
    },
  ]);
});
test("an unsupported layout watch stops reconnecting", async () => {
  vi.useFakeTimers();
  try {
    const calls: number[] = [];
    const unavailable = {
      target: {
        via: "local",
        environmentId: "env-old",
      },
      api: {
        post: async () => {
          calls.push(Date.now());
          return new Response(null, {
            status: 501,
          });
        },
      },
    } as unknown as EnvironmentClient;
    const { unmount } = renderHook(() => useLayoutLive(unavailable, "core-1"), {
      wrapper,
    });
    await act(async () => {
      await vi.advanceTimersByTimeAsync(0);
    });
    expect(calls).toHaveLength(1);
    await act(async () => {
      await vi.advanceTimersByTimeAsync(60_000);
    });
    expect(calls).toHaveLength(1);
    unmount();
  } finally {
    vi.useRealTimers();
  }
});
test("layout reads discard only invalid repository projections from older daemons", () => {
  const oldProjection = {
    branch: "main",
    head: null,
    behind: 2,
    worktrees: [
      {
        path: "/repo/sigo",
        branch: "main",
        head: "1111111",
      },
    ],
  };
  const projection = {
    commonDir: "/repo/sigo/.git",
    ...oldProjection,
    checkout: {
      path: "/repo/sigo",
      branch: "main",
      head: null,
      behind: 2,
      linked: false,
    },
  };
  const view = parseLayoutView({
    version: 4,
    value: {
      spaces: [
        {
          id: "sp-old",
          name: "旧环境",
          tabs: [],
        },
        {
          id: "sp-new",
          name: "新环境",
          tabs: [],
        },
      ],
    },
    repositories: {
      "sp-old": oldProjection,
      "sp-new": projection,
    },
    pendingRepositories: ["sp-old"],
  });
  // Layout itself remains usable (sidebar, rename, and closing panes depend on it); invalid old projection only drops the branch for that row.
  expect(view.value?.spaces.map(({ name }) => name)).toEqual(["旧环境", "新环境"]);
  expect(view.version).toBe(4);
  expect(view.repositories?.["sp-old"]).toBeUndefined();
  expect(view.repositories?.["sp-new"]).toMatchObject({
    commonDir: "/repo/sigo/.git",
  });
  expect(view.pendingRepositories).toEqual(["sp-old"]);
  // Older environments missing repositories still parse.
  expect(
    parseLayoutView({
      version: 1,
      value: {
        spaces: [],
      },
    }).repositories,
  ).toBeUndefined();
});
test("落点和主目录逐条校验，坏项只丢自己（SIGO-195）", () => {
  const view = parseLayoutView({
    version: 4,
    value: {
      spaces: [],
    },
    places: {
      "sp-a": "/repo/a",
      "sp-b": 42,
    },
    home: "/Users/developer",
  });
  expect(view.places).toEqual({
    "sp-a": "/repo/a",
  });
  expect(view.home).toBe("/Users/developer");
  expect(
    parseLayoutView({
      version: 1,
      value: {
        spaces: [],
      },
    }).places,
  ).toBeUndefined();
});
test("完整读取和推送替换落点，写入回执沿用上一份", () => {
  const current = {
    version: 3,
    value: {
      spaces: [
        {
          id: "sp-a",
          name: "",
          tabs: [],
        },
      ],
    },
    places: {
      "sp-a": "/repo/a",
    },
    home: "/Users/developer",
  };
  // Push with new places: replace directly so Space name updates when directory changes.
  const pushed = mergeLayoutView(current, {
    version: 4,
    value: current.value,
    places: {
      "sp-a": "/repo/b",
    },
    home: "/Users/developer",
  });
  expect(pushed.places).toEqual({
    "sp-a": "/repo/b",
  });
  // Write receipt lacks places: keep the previous one to avoid briefly reverting to folder after rename.
  const receipt = mergeLayoutView(pushed, {
    version: 5,
    value: current.value,
  });
  expect(receipt.places).toEqual({
    "sp-a": "/repo/b",
  });
  expect(receipt.home).toBe("/Users/developer");
});
test("完整读取把待定落点归一为空，推送快照沿用上一份（SIGO-198 review J6）", () => {
  const projection = {
    commonDir: "/repo/sigo/.git",
    branch: "main",
    head: null,
    behind: 0,
    worktrees: [
      {
        path: "/repo/sigo",
        branch: "main",
        head: "1111111",
      },
    ],
    checkout: {
      path: "/repo/sigo",
      branch: "main",
      head: null,
      behind: 0,
      linked: false,
    },
  };
  const current = {
    version: 3,
    value: {
      spaces: [
        {
          id: "sp-a",
          name: "a",
          tabs: [],
        },
      ],
    },
    repositories: {
      "sp-a": projection,
    },
    pendingRepositories: ["sp-a"],
  };
  // Push carries layout only: keep pendingRepositories and repositories from the previous read.
  const pushed = mergeLayoutView(current, {
    version: 4,
    value: current.value,
  });
  expect(pushed.pendingRepositories).toEqual(["sp-a"]);
  expect(pushed.repositories?.["sp-a"]?.commonDir).toBe("/repo/sigo/.git");

  // Full read after place recovery: server returns empty pendingRepositories; normalize to empty even if older services omit it.
  const recovered = mergeLayoutView(current, {
    version: 4,
    value: current.value,
    repositories: {
      "sp-a": projection,
    },
  });
  expect(recovered.pendingRepositories).toEqual([]);
  const explicit = mergeLayoutView(current, {
    version: 4,
    value: current.value,
    repositories: {
      "sp-a": projection,
    },
    pendingRepositories: [],
  });
  expect(explicit.pendingRepositories).toEqual([]);
});
test("旧查询结果不覆盖推送已经落地的新版本", () => {
  const current = {
    version: 3,
    value: {
      spaces: [],
    },
  };
  const stale = {
    version: 2,
    value: {
      spaces: [],
    },
  };
  expect(mergeLayoutView(current, stale)).toBe(current);
  // layoutQuery's structuralSharing uses the same merge: React Query keeps the newer snapshot even when a stale response arrives.
  const sharing = layoutQuery(computer, "core-1").structuralSharing;
  expect(typeof sharing).toBe("function");
  if (typeof sharing !== "function") throw new Error("layoutQuery 没有合并函数。");
  expect(sharing(current, stale)).toBe(current);
  expect(sharing(stale, current)).toEqual(current);
  // Same version and content: preserve the old object reference so idle polling and duplicate receipts do not trigger re-renders.
  const same = {
    version: 3,
    value: {
      spaces: [],
    },
  };
  expect(mergeLayoutView(current, same)).toBe(current);
  expect(sharing(current, same)).toBe(current);
});
test("推送连上后立刻断开时逐步退避，不按最短间隔反复重连", async () => {
  vi.useFakeTimers();
  try {
    const calls: number[] = [];
    const live = {
      target: {
        via: "local",
        environmentId: "env-live",
      },
      api: {
        post: async () => {
          calls.push(Date.now());
          return new Response(
            new ReadableStream<Uint8Array>({
              start(controller) {
                controller.close();
              },
            }),
            {
              status: 200,
            },
          );
        },
      },
    } as unknown as EnvironmentClient;
    const { unmount } = renderHook(() => useLayoutLive(live, "core-1"), {
      wrapper,
    });
    await act(async () => {
      await vi.advanceTimersByTimeAsync(0);
    });
    expect(calls).toHaveLength(1);
    // First reconnect waits 500ms; if receiving 200 reset backoff, it would reconnect immediately here.
    await act(async () => {
      await vi.advanceTimersByTimeAsync(499);
    });
    expect(calls).toHaveLength(1);
    await act(async () => {
      await vi.advanceTimersByTimeAsync(1);
    });
    expect(calls).toHaveLength(2);
    // Second reconnect waits 1 s.
    await act(async () => {
      await vi.advanceTimersByTimeAsync(999);
    });
    expect(calls).toHaveLength(2);
    await act(async () => {
      await vi.advanceTimersByTimeAsync(1);
    });
    expect(calls).toHaveLength(3);
    unmount();
  } finally {
    vi.useRealTimers();
  }
});
test("create-terminal 遇服务端 504 outcome_unknown 或发出后断线抛出 LayoutWriteOutcomeUnknown 且绝不重试", async () => {
  let editCalls = 0;
  let mode: "server_unknown" | "network_drop" | "definite_reject" = "server_unknown";
  const target = {
    target: {
      via: "local",
      environmentId: "env-write-unknown",
    },
    api: {
      post: (path: string) => {
        if (path !== "/api/layout/edit") {
          return {
            json: async () => ({
              version: 1,
              value: {
                spaces: [],
              },
            }),
          };
        }
        editCalls += 1;
        if (mode === "server_unknown") {
          return ky.post("http://localhost/unknown", {
            retry: 0,
            fetch: async () =>
              new Response(
                JSON.stringify({
                  error: "outcome_unknown",
                  outcomeUnknown: true,
                }),
                {
                  status: 504,
                  headers: {
                    "Content-Type": "application/json",
                  },
                },
              ),
          });
        }
        if (mode === "network_drop") {
          return {
            json: async () => {
              throw new TypeError("Failed to fetch");
            },
          };
        }
        return ky.post("http://localhost/reject", {
          retry: 0,
          fetch: async () =>
            new Response(
              JSON.stringify({
                error: "control_denied",
              }),
              {
                status: 403,
                headers: {
                  "Content-Type": "application/json",
                },
              },
            ),
        });
      },
    },
  } as unknown as EnvironmentClient;
  const { result } = renderHook(() => useLayout(target, "core-1"), {
    wrapper,
  });
  await waitFor(() => expect(result.current.layout.data?.version).toBe(1));
  const intent: LayoutIntent = {
    kind: "create-terminal",
    id: crypto.randomUUID(),
    placement: {
      kind: "tab",
      spaceId: "sp-a",
    },
    run: {
      kind: "shell",
    },
    worktree: null,
  };

  // 1. Server returns 504 outcome_unknown -> LayoutWriteOutcomeUnknown, sent only once
  await expect(
    act(async () => {
      await result.current.edit.mutateAsync({
        version: 1,
        intent,
      });
    }),
  ).rejects.toBeInstanceOf(LayoutWriteOutcomeUnknown);
  expect(editCalls).toBe(1);

  // 2. Network drops after sending -> LayoutWriteOutcomeUnknown, sent only once
  mode = "network_drop";
  await expect(
    act(async () => {
      await result.current.edit.mutateAsync({
        version: 1,
        intent,
      });
    }),
  ).rejects.toBeInstanceOf(LayoutWriteOutcomeUnknown);
  expect(editCalls).toBe(2);

  // 3. Definite rejection (403) -> stays HTTPError (not LayoutWriteOutcomeUnknown / not LayoutWriteUnsent)
  mode = "definite_reject";
  let caught: unknown;
  await act(async () => {
    try {
      await result.current.edit.mutateAsync({
        version: 1,
        intent,
      });
    } catch (error) {
      caught = error;
    }
  });
  expect(caught).not.toBeInstanceOf(LayoutWriteOutcomeUnknown);
  expect(caught).not.toBeInstanceOf(LayoutWriteUnsent);
  expect(editCalls).toBe(3);

  // 4. Missing computer before sending -> LayoutWriteUnsent (not sent)
  const disconnected = renderHook(() => useLayout(undefined, "core-1"), {
    wrapper,
  });
  await expect(
    act(async () => {
      await disconnected.result.current.edit.mutateAsync({
        version: 1,
        intent,
      });
    }),
  ).rejects.toBeInstanceOf(LayoutWriteUnsent);
});
test("useLayoutLiveBatch 多 core 复用单条 /api/layout/watch 流并按 coreId 分别写回缓存", async () => {
  const payloads: unknown[] = [];
  const encoder = new TextEncoder();
  const client = {
    target: {
      via: "local",
      environmentId: "env-batch",
    },
    api: {
      post: async (
        _path: string,
        options?: {
          json?: unknown;
        },
      ) => {
        payloads.push(options?.json);
        return new Response(
          new ReadableStream<Uint8Array>({
            start(controller) {
              controller.enqueue(
                encoder.encode(
                  layoutTopicFrames({
                    "core-a": {
                      version: 2,
                      value: {
                        spaces: [],
                      },
                    },
                    "core-b": {
                      version: 5,
                      value: {
                        spaces: [],
                      },
                    },
                  }),
                ),
              );
            },
          }),
          {
            status: 200,
          },
        );
      },
    },
  } as unknown as EnvironmentClient;
  const queryClient = createTestQueryClient();
  const localWrapper = ({ children }: { children: ReactNode }) => (
    <QueryClientProvider client={queryClient}>
      <WorkbenchFixture>{children}</WorkbenchFixture>
    </QueryClientProvider>
  );
  const { result, unmount } = renderHook(
    () => {
      useLayoutLiveBatch(client, ["core-b", "core-a"]);
      return {
        liveA: useLayoutPushAvailable(client, "core-a"),
        liveB: useLayoutPushAvailable(client, "core-b"),
      };
    },
    {
      wrapper: localWrapper,
    },
  );
  await waitFor(() =>
    expect(result.current).toEqual({
      liveA: true,
      liveB: true,
    }),
  );
  expect(payloads).toEqual([
    {
      subscription: true,
      coreIds: ["core-a", "core-b"],
    },
  ]);
  expect(
    queryClient.getQueryData(["environment", "local:env-batch", "layout", "core-a"]),
  ).toMatchObject({
    version: 2,
  });
  expect(
    queryClient.getQueryData(["environment", "local:env-batch", "layout", "core-b"]),
  ).toMatchObject({
    version: 5,
  });
  unmount();
});

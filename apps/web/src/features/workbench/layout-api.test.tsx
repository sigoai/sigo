import type { LayoutIntent, LayoutNode, MovePaneIntent } from "@sigo/layout/contract";
import { remoteEnvironmentKey } from "@sigo/state/react";
import { createTestQueryClient } from "@sigo/state/testing";
import { QueryClientProvider } from "@tanstack/react-query";
import { act, renderHook, waitFor } from "@testing-library/react";
import { HTTPError } from "ky";
import ky from "ky";
import { useState, type ReactNode } from "react";
import { afterEach, expect, test, vi } from "vitest";

import type { EnvironmentClient } from "../environment/environment-api.ts";
import { tabKey, type CanvasStage } from "./canvas-stage.ts";
import {
  directCreateErrorMessage,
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
  useMovePaneUnsupported,
} from "./layout-api.ts";
import type { Rect } from "./pane-layout.ts";
import { movePaneTransitionOptions } from "./use-pane-drag.ts";
import { createWorkbenchStores, WorkbenchStoresProvider } from "./workbench-stores.tsx";

// Layout query (SIGO-97 B6): when the new-terminal modal has no placement, coreId is empty and must not request the environment with an empty coreId.

const requests = vi.hoisted(() => [] as { coreId: unknown }[]);

vi.mock("../environment/environment-api.ts", async (original) => ({
  ...(await original<typeof import("../environment/environment-api.ts")>()),
  workbenchProof: async (client: { api: unknown }) => ({
    proof: {},
    lease: { client, api: client.api, session: undefined },
  }),
}));

/** Mock computer client: only records coreId from requests. */
const computer = {
  target: { via: "local", environmentId: "env" },
  api: {
    post: (_path: string, { json }: { json: { coreId: unknown } }) => {
      requests.push({ coreId: json.coreId });
      return { json: async () => ({ version: 1, value: { spaces: [] } }) };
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

test("有 core 时读布局", async () => {
  const { result } = renderHook(() => useLayout(computer, "core-1"), { wrapper });
  await waitFor(() => expect(result.current.layout.data?.version).toBe(1));
  expect(requests).toEqual([{ coreId: "core-1" }]);
});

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
      intent: { kind: "move-tab", spaceId: "sp-a", tabId: "tb-a", index: 1 },
    },
    issue: LayoutPreviewChanged,
  },
] satisfies {
  name: string;
  submission: { intent: LayoutIntent; preview?: true };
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
                content: { terminal },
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
    target: { via: "local", environmentId: "env-conflict" },
    api: {
      post: (path: string, options: { json: unknown }) => {
        if (path !== "/api/layout/edit") return { json: async () => current };
        edits.push(options.json);
        current = snapshot(2, "t2");
        return ky.post("http://localhost/conflict", {
          retry: 0,
          fetch: async () =>
            new Response(JSON.stringify(current), {
              status: 409,
              headers: { "Content-Type": "application/json" },
            }),
        });
      },
    },
  } as unknown as EnvironmentClient;
  const { result } = renderHook(() => useLayout(target, "core-1"), { wrapper });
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

test("没有 core 或电脑时不请求", async () => {
  const empty = renderHook(() => useLayout(computer, ""), { wrapper });
  const noComputer = renderHook(() => useLayout(undefined, "core-1"), { wrapper });
  // Control group: at the same time the query with a core already sent a request, while the two with empty coreId sent none.
  const control = renderHook(() => useLayout(computer, "core-2"), { wrapper });
  await waitFor(() => expect(control.result.current.layout.data?.version).toBe(1));
  expect(requests).toEqual([{ coreId: "core-2" }]);
  expect(empty.result.current.layout.fetchStatus).toBe("idle");
  expect(noComputer.result.current.layout.fetchStatus).toBe("idle");
});

test("电脑离线或机器断线时布局查询不轮询，恢复后重新读（SIGO-195 review A5）", async () => {
  const query = renderHook(
    ({ enabled }: { enabled: boolean }) => useLayout(computer, "core-1", enabled),
    {
      wrapper,
      initialProps: { enabled: false },
    },
  );
  await new Promise((done) => setTimeout(done, 50));
  expect(requests).toHaveLength(0);
  expect(query.result.current.layout.fetchStatus).toBe("idle");
  // Immediately starts reading via the same query once back online (enabled becomes true).
  query.rerender({ enabled: true });
  await waitFor(() => expect(query.result.current.layout.data?.version).toBe(1));
  expect(requests).toEqual([{ coreId: "core-1" }]);
});

test("推送路由 404/501 时直接退回轮询，不再反复重连（SIGO-195 review C5）", async () => {
  vi.useFakeTimers();
  try {
    const calls: number[] = [];
    const unavailable = {
      target: { via: "local", environmentId: "env-old" },
      api: {
        post: async () => {
          calls.push(Date.now());
          return new Response(null, { status: 501 });
        },
      },
    } as unknown as EnvironmentClient;
    const { unmount } = renderHook(() => useLayoutLive(unavailable, "core-1"), { wrapper });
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
    worktrees: [{ path: "/repo/sigo", branch: "main", head: "1111111" }],
  };
  const projection = {
    commonDir: "/repo/sigo/.git",
    ...oldProjection,
    checkout: { path: "/repo/sigo", branch: "main", head: null, behind: 2, linked: false },
  };
  const view = parseLayoutView({
    version: 4,
    value: {
      spaces: [
        { id: "sp-old", name: "旧环境", tabs: [] },
        { id: "sp-new", name: "新环境", tabs: [] },
      ],
    },
    repositories: { "sp-old": oldProjection, "sp-new": projection },
    pendingRepositories: ["sp-old"],
  });
  // Layout itself remains usable (sidebar, rename, and closing panes depend on it); invalid old projection only drops the branch for that row.
  expect(view.value?.spaces.map(({ name }) => name)).toEqual(["旧环境", "新环境"]);
  expect(view.version).toBe(4);
  expect(view.repositories?.["sp-old"]).toBeUndefined();
  expect(view.repositories?.["sp-new"]).toMatchObject({ commonDir: "/repo/sigo/.git" });
  expect(view.pendingRepositories).toEqual(["sp-old"]);
  // Older environments missing repositories still parse.
  expect(parseLayoutView({ version: 1, value: { spaces: [] } }).repositories).toBeUndefined();
});

test("落点和主目录逐条校验，坏项只丢自己（SIGO-195）", () => {
  const view = parseLayoutView({
    version: 4,
    value: { spaces: [] },
    places: { "sp-a": "/repo/a", "sp-b": 42 },
    home: "/Users/developer",
  });
  expect(view.places).toEqual({ "sp-a": "/repo/a" });
  expect(view.home).toBe("/Users/developer");
  expect(parseLayoutView({ version: 1, value: { spaces: [] } }).places).toBeUndefined();
});

test("完整读取和推送替换落点，写入回执沿用上一份", () => {
  const current = {
    version: 3,
    value: { spaces: [{ id: "sp-a", name: "", tabs: [] }] },
    places: { "sp-a": "/repo/a" },
    home: "/Users/developer",
  };
  // Push with new places: replace directly so Space name updates when directory changes.
  const pushed = mergeLayoutView(current, {
    version: 4,
    value: current.value,
    places: { "sp-a": "/repo/b" },
    home: "/Users/developer",
  });
  expect(pushed.places).toEqual({ "sp-a": "/repo/b" });
  // Write receipt lacks places: keep the previous one to avoid briefly reverting to folder after rename.
  const receipt = mergeLayoutView(pushed, { version: 5, value: current.value });
  expect(receipt.places).toEqual({ "sp-a": "/repo/b" });
  expect(receipt.home).toBe("/Users/developer");
});

test("完整读取把待定落点归一为空，推送快照沿用上一份（SIGO-198 review J6）", () => {
  const projection = {
    commonDir: "/repo/sigo/.git",
    branch: "main",
    head: null,
    behind: 0,
    worktrees: [{ path: "/repo/sigo", branch: "main", head: "1111111" }],
    checkout: { path: "/repo/sigo", branch: "main", head: null, behind: 0, linked: false },
  };
  const current = {
    version: 3,
    value: { spaces: [{ id: "sp-a", name: "a", tabs: [] }] },
    repositories: { "sp-a": projection },
    pendingRepositories: ["sp-a"],
  };
  // Push carries layout only: keep pendingRepositories and repositories from the previous read.
  const pushed = mergeLayoutView(current, { version: 4, value: current.value });
  expect(pushed.pendingRepositories).toEqual(["sp-a"]);
  expect(pushed.repositories?.["sp-a"]?.commonDir).toBe("/repo/sigo/.git");

  // Full read after place recovery: server returns empty pendingRepositories; normalize to empty even if older services omit it.
  const recovered = mergeLayoutView(current, {
    version: 4,
    value: current.value,
    repositories: { "sp-a": projection },
  });
  expect(recovered.pendingRepositories).toEqual([]);
  const explicit = mergeLayoutView(current, {
    version: 4,
    value: current.value,
    repositories: { "sp-a": projection },
    pendingRepositories: [],
  });
  expect(explicit.pendingRepositories).toEqual([]);
});

test("旧查询结果不覆盖推送已经落地的新版本", () => {
  const current = { version: 3, value: { spaces: [] } };
  const stale = { version: 2, value: { spaces: [] } };
  expect(mergeLayoutView(current, stale)).toBe(current);
  // layoutQuery's structuralSharing uses the same merge: React Query keeps the newer snapshot even when a stale response arrives.
  const sharing = layoutQuery(computer, "core-1").structuralSharing;
  expect(typeof sharing).toBe("function");
  if (typeof sharing !== "function") throw new Error("layoutQuery 没有合并函数。");
  expect(sharing(current, stale)).toBe(current);
  expect(sharing(stale, current)).toEqual(current);
  // Same version and content: preserve the old object reference so idle polling and duplicate receipts do not trigger re-renders.
  const same = { version: 3, value: { spaces: [] } };
  expect(mergeLayoutView(current, same)).toBe(current);
  expect(sharing(current, same)).toBe(current);
});

test("推送连上后立刻断开时逐步退避，不按最短间隔反复重连", async () => {
  vi.useFakeTimers();
  try {
    const calls: number[] = [];
    const live = {
      target: { via: "local", environmentId: "env-live" },
      api: {
        post: async () => {
          calls.push(Date.now());
          return new Response(
            new ReadableStream<Uint8Array>({
              start(controller) {
                controller.close();
              },
            }),
            { status: 200 },
          );
        },
      },
    } as unknown as EnvironmentClient;
    const { unmount } = renderHook(() => useLayoutLive(live, "core-1"), { wrapper });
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
    target: { via: "local", environmentId: "env-write-unknown" },
    api: {
      post: (path: string) => {
        if (path !== "/api/layout/edit") {
          return { json: async () => ({ version: 1, value: { spaces: [] } }) };
        }
        editCalls += 1;
        if (mode === "server_unknown") {
          return ky.post("http://localhost/unknown", {
            retry: 0,
            fetch: async () =>
              new Response(JSON.stringify({ error: "outcome_unknown", outcomeUnknown: true }), {
                status: 504,
                headers: { "Content-Type": "application/json" },
              }),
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
            new Response(JSON.stringify({ error: "control_denied" }), {
              status: 403,
              headers: { "Content-Type": "application/json" },
            }),
        });
      },
    },
  } as unknown as EnvironmentClient;

  const { result } = renderHook(() => useLayout(target, "core-1"), { wrapper });
  await waitFor(() => expect(result.current.layout.data?.version).toBe(1));

  const intent: LayoutIntent = {
    kind: "create-terminal",
    id: crypto.randomUUID(),
    placement: { kind: "tab", spaceId: "sp-a" },
    run: { kind: "shell" },
    worktree: null,
  };

  // 1. Server returns 504 outcome_unknown -> LayoutWriteOutcomeUnknown, sent only once
  await expect(
    act(async () => {
      await result.current.edit.mutateAsync({ version: 1, intent });
    }),
  ).rejects.toBeInstanceOf(LayoutWriteOutcomeUnknown);
  expect(editCalls).toBe(1);

  // 2. Network drops after sending -> LayoutWriteOutcomeUnknown, sent only once
  mode = "network_drop";
  await expect(
    act(async () => {
      await result.current.edit.mutateAsync({ version: 1, intent });
    }),
  ).rejects.toBeInstanceOf(LayoutWriteOutcomeUnknown);
  expect(editCalls).toBe(2);

  // 3. Definite rejection (403) -> stays HTTPError (not LayoutWriteOutcomeUnknown / not LayoutWriteUnsent)
  mode = "definite_reject";
  let caught: unknown;
  await act(async () => {
    try {
      await result.current.edit.mutateAsync({ version: 1, intent });
    } catch (error) {
      caught = error;
    }
  });
  expect(caught).not.toBeInstanceOf(LayoutWriteOutcomeUnknown);
  expect(caught).not.toBeInstanceOf(LayoutWriteUnsent);
  expect(editCalls).toBe(3);

  // 4. Missing computer before sending -> LayoutWriteUnsent (not sent)
  const disconnected = renderHook(() => useLayout(undefined, "core-1"), { wrapper });
  await expect(
    act(async () => {
      await disconnected.result.current.edit.mutateAsync({ version: 1, intent });
    }),
  ).rejects.toBeInstanceOf(LayoutWriteUnsent);
});

test("useLayoutLiveBatch 多 core 复用单条 /api/layout/watch 流并按 coreId 分别写回缓存", async () => {
  const payloads: unknown[] = [];
  const encoder = new TextEncoder();
  const client = {
    target: { via: "local", environmentId: "env-batch" },
    api: {
      post: async (_path: string, options?: { json?: unknown }) => {
        payloads.push(options?.json);
        return new Response(
          new ReadableStream<Uint8Array>({
            start(controller) {
              controller.enqueue(
                encoder.encode(
                  JSON.stringify({
                    kind: "snapshot",
                    coreId: "core-a",
                    snapshot: { version: 2, value: { spaces: [] } },
                  }) +
                    "\n" +
                    JSON.stringify({
                      kind: "snapshot",
                      coreId: "core-b",
                      snapshot: { version: 5, value: { spaces: [] } },
                    }) +
                    "\n",
                ),
              );
            },
          }),
          { status: 200 },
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
    { wrapper: localWrapper },
  );

  await waitFor(() => expect(result.current).toEqual({ liveA: true, liveB: true }));
  expect(payloads).toEqual([{ coreIds: ["core-a", "core-b"] }]);
  expect(
    queryClient.getQueryData(["environment", "local:env-batch", "layout", "core-a"]),
  ).toMatchObject({ version: 2 });
  expect(
    queryClient.getQueryData(["environment", "local:env-batch", "layout", "core-b"]),
  ).toMatchObject({ version: 5 });
  unmount();
});

test("directCreateErrorMessage maps direct new-tab errors without falling back to a dialog", () => {
  const httpError = (status: number) =>
    new HTTPError(new Response(null, { status }), new Request("http://local/api/layout/edit"), {
      method: "POST",
      headers: new Headers(),
    } as never);

  expect(directCreateErrorMessage("tab", httpError(400))).toEqual({
    message: "This computer's Sigo version does not support direct new tabs.",
    outcomeUnknown: false,
  });
  expect(directCreateErrorMessage("tab", httpError(403))).toEqual({
    message: "This computer does not allow this device to create terminals.",
    outcomeUnknown: false,
  });
  expect(directCreateErrorMessage("tab", new LayoutWriteUnsent())).toEqual({
    message: "New tab request was not sent. Check your connection and try again.",
    outcomeUnknown: false,
  });
  expect(directCreateErrorMessage("tab", new LayoutWriteOutcomeUnknown())).toEqual({
    message:
      "New tab outcome unknown. Check the shared directory and current layout before creating another tab.",
    outcomeUnknown: true,
  });
  expect(directCreateErrorMessage("tab", new Error("boom"))).toEqual({
    message: "Could not confirm whether the tab was created. Check the current layout.",
    outcomeUnknown: false,
  });
});

function rowSnapshot(version: number, children: LayoutNode[]) {
  return {
    version,
    value: {
      spaces: [
        {
          id: "sp-1",
          tabs: [
            {
              id: "tb-1",
              root: {
                id: "row-1",
                type: "row",
                children,
              },
            },
          ],
        },
      ],
    },
  };
}

function blockNode(id: string, terminal: string, weight?: number): LayoutNode {
  return {
    id,
    type: "block",
    content: { terminal },
    ...(weight !== undefined && { size: { weight } }),
  };
}

function rowChildIds(data: { value?: { spaces?: { tabs?: { root?: LayoutNode }[] }[] } | null }) {
  return data.value?.spaces?.[0]?.tabs?.[0]?.root?.children?.map((node) => node.id) ?? [];
}

function rowChildWeights(data: {
  value?: { spaces?: { tabs?: { root?: LayoutNode }[] }[] } | null;
}) {
  return data.value?.spaces?.[0]?.tabs?.[0]?.root?.children?.map((node) => node.size?.weight) ?? [];
}

function deferred<T>() {
  let resolve!: (value: T) => void;
  let reject!: (reason?: unknown) => void;
  const promise = new Promise<T>((res, rej) => {
    resolve = res;
    reject = rej;
  });
  return { promise, resolve, reject };
}

const swapIntent: MovePaneIntent = {
  kind: "move-pane",
  id: "11111111-1111-4111-8111-111111111111",
  spaceId: "sp-1",
  tabId: "tb-1",
  paneId: "p-a",
  target: { paneId: "p-b", zone: "center" },
};

test("move-pane presents an isolated prediction before the authoritative response (SIGO-438)", async () => {
  const initial = rowSnapshot(1, [blockNode("p-a", "t-a", 1), blockNode("p-b", "t-b", 3)]);
  const serverAuthoritative = rowSnapshot(2, [
    blockNode("p-b", "t-b", 1),
    blockNode("p-a", "t-a", 3),
    blockNode("p-c", "t-c", 2),
  ]);
  let serverCurrent = initial;
  const editReply = deferred<{ snapshot: typeof serverAuthoritative; obsolete: boolean }>();

  const target = {
    target: { via: "local", environmentId: "env-predict-ok" },
    api: {
      post: (path: string) => {
        if (path === "/api/layout/edit") {
          return { json: () => editReply.promise };
        }
        return { json: async () => serverCurrent };
      },
    },
  } as unknown as EnvironmentClient;

  const queryClient = createTestQueryClient();
  const localWrapper = ({ children }: { children: ReactNode }) => (
    <QueryClientProvider client={queryClient}>
      <WorkbenchFixture>{children}</WorkbenchFixture>
    </QueryClientProvider>
  );

  const { result } = renderHook(() => useLayout(target, "core-1"), { wrapper: localWrapper });
  await waitFor(() => expect(result.current.layout.data?.version).toBe(1));
  expect(rowChildIds(result.current.layout.data!)).toEqual(["p-a", "p-b"]);

  const beforePredictChildIds: string[][] = [];
  let movePromise!: ReturnType<typeof result.current.movePane>;
  act(() => {
    movePromise = result.current.movePane(swapIntent, {
      onBeforePredict: () => {
        const cached = queryClient.getQueryData<{
          value?: { spaces?: { tabs?: { root?: LayoutNode }[] }[] };
        }>(["environment", "local:env-predict-ok", "layout", "core-1"]);
        beforePredictChildIds.push(rowChildIds(cached ?? {}));
      },
    });
  });

  // The origin renders its prediction while the shared cache remains authoritative.
  expect(beforePredictChildIds).toEqual([["p-a", "p-b"]]);
  const cachedImmediate = queryClient.getQueryData<{
    version?: number;
    value?: { spaces?: { tabs?: { root?: LayoutNode }[] }[] };
  }>(["environment", "local:env-predict-ok", "layout", "core-1"]);
  expect(cachedImmediate?.version).toBe(1);
  expect(rowChildIds(cachedImmediate ?? {})).toEqual(["p-a", "p-b"]);
  await waitFor(() => expect(rowChildIds(result.current.layout.data!)).toEqual(["p-b", "p-a"]));
  expect(result.current.layout.data?.version).toBe(1);
  expect(rowChildWeights(result.current.layout.data!)).toEqual([1, 3]);

  // Authoritative server snapshot completely replaces prediction with no client-side merge.
  serverCurrent = serverAuthoritative;
  let outcome: Awaited<typeof movePromise> | undefined;
  await act(async () => {
    editReply.resolve({ snapshot: serverAuthoritative, obsolete: false });
    outcome = await movePromise;
  });

  expect(outcome).toEqual({ kind: "settled", snapshot: serverAuthoritative });
  await waitFor(() => expect(result.current.layout.data?.version).toBe(2));
  expect(rowChildIds(result.current.layout.data!)).toEqual(["p-b", "p-a", "p-c"]);
});

test("watch event overwrites predicted move-pane layout and subsequent error rollback does not revert newer watch snapshot (SIGO-438)", async () => {
  const initial = rowSnapshot(1, [blockNode("p-a", "t-a", 1), blockNode("p-b", "t-b", 1)]);
  const watchSnapshot = rowSnapshot(2, [blockNode("p-c", "t-c", 1), blockNode("p-a", "t-a", 1)]);
  let serverCurrent = initial;
  const editReply = deferred<Response>();
  const encoder = new TextEncoder();
  let pushEvent!: (line: string) => void;

  const target = {
    target: {
      via: "relay",
      service: new URL("https://layout.test"),
      environmentId: "env-watch-race",
    },
    api: {
      post: (path: string) => {
        if (path === "/api/layout/watch") {
          return Promise.resolve(
            new Response(
              new ReadableStream<Uint8Array>({
                start(controller) {
                  pushEvent = (line) => controller.enqueue(encoder.encode(`${line}\n`));
                },
              }),
              { status: 200 },
            ),
          );
        }
        if (path === "/api/layout/edit") {
          return ky.post("http://localhost/edit", {
            retry: 0,
            fetch: () => editReply.promise,
          });
        }
        return { json: async () => serverCurrent };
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
      useLayoutLive(target, "core-1");
      return useLayout(target, "core-1");
    },
    { wrapper: localWrapper },
  );

  await waitFor(() => expect(result.current.layout.data?.version).toBe(1));
  await waitFor(() => expect(pushEvent).toBeTypeOf("function"));

  const rollbackReasons: string[] = [];
  let movePromise!: ReturnType<typeof result.current.movePane>;
  act(() => {
    movePromise = result.current.movePane(swapIntent, {
      onBeforeRollback: (reason) => rollbackReasons.push(reason),
    });
  });

  await waitFor(() => expect(rowChildIds(result.current.layout.data!)).toEqual(["p-b", "p-a"]));

  // Authoritative watch event arrives while the move-pane request is still in flight.
  serverCurrent = watchSnapshot;
  act(() => {
    pushEvent(
      JSON.stringify({
        kind: "snapshot",
        coreId: "core-1",
        snapshot: watchSnapshot,
      }),
    );
  });

  await waitFor(() => expect(result.current.layout.data?.version).toBe(2));
  expect(rowChildIds(result.current.layout.data!)).toEqual(["p-c", "p-a"]);

  // Now the in-flight mutation fails with 500: rollback must NOT revert version 2 back to version 1.
  let outcome: Awaited<typeof movePromise> | undefined;
  await act(async () => {
    editReply.resolve(
      new Response(JSON.stringify({ error: "internal_error" }), {
        status: 500,
        headers: { "Content-Type": "application/json" },
      }),
    );
    outcome = await movePromise;
  });

  expect(outcome).toMatchObject({ kind: "error", rolledBack: false });
  // Conflicting watch event triggered a single FLIP rollback to the incoming authoritative layout; the later 500 error did not roll back again.
  expect(rollbackReasons).toEqual(["obsolete"]);
  expect(result.current.layout.data?.version).toBe(2);
  expect(rowChildIds(result.current.layout.data!)).toEqual(["p-c", "p-a"]);
  unmount();
});

test("move-pane replays on 409 conflict without rolling back when retry succeeds (SIGO-438)", async () => {
  const initial = rowSnapshot(1, [blockNode("p-a", "t-a", 1), blockNode("p-b", "t-b", 1)]);
  const conflict = rowSnapshot(2, [
    blockNode("p-a", "t-a", 1),
    blockNode("p-b", "t-b", 1),
    blockNode("p-c", "t-c", 1),
  ]);
  const settled = rowSnapshot(3, [
    blockNode("p-b", "t-b", 1),
    blockNode("p-a", "t-a", 1),
    blockNode("p-c", "t-c", 1),
  ]);
  let serverCurrent = initial;
  const sentVersions: number[] = [];

  const target = {
    target: { via: "local", environmentId: "env-move-409" },
    api: {
      post: (path: string, options: { json: { version?: number } }) => {
        if (path !== "/api/layout/edit") return { json: async () => serverCurrent };
        sentVersions.push(options.json.version ?? -1);
        if (sentVersions.length === 1) {
          serverCurrent = conflict;
          return ky.post("http://localhost/conflict", {
            retry: 0,
            fetch: async () =>
              new Response(JSON.stringify(conflict), {
                status: 409,
                headers: { "Content-Type": "application/json" },
              }),
          });
        }
        serverCurrent = settled;
        return { json: async () => ({ snapshot: settled, obsolete: false }) };
      },
    },
  } as unknown as EnvironmentClient;

  const { result } = renderHook(() => useLayout(target, "core-1"), { wrapper });
  await waitFor(() => expect(result.current.layout.data?.version).toBe(1));

  const rollbackReasons: string[] = [];
  let outcome: Awaited<ReturnType<typeof result.current.movePane>> | undefined;
  await act(async () => {
    outcome = await result.current.movePane(swapIntent, {
      onBeforeRollback: (reason) => rollbackReasons.push(reason),
    });
  });

  expect(sentVersions).toEqual([1, 2]);
  expect(rollbackReasons).toEqual([]);
  expect(outcome).toEqual({ kind: "settled", snapshot: settled });
  await waitFor(() => expect(result.current.layout.data?.version).toBe(3));
  expect(rowChildIds(result.current.layout.data!)).toEqual(["p-b", "p-a", "p-c"]);
});

test("move-pane rolls back to authoritative snapshot and signals obsolete when server returns obsolete (SIGO-438)", async () => {
  const initial = rowSnapshot(1, [blockNode("p-a", "t-a", 1), blockNode("p-b", "t-b", 1)]);
  const obsoleteSnapshot = rowSnapshot(1, [blockNode("p-a", "t-a", 1)]);
  let serverCurrent = initial;
  const editReply = deferred<{ snapshot: typeof obsoleteSnapshot; obsolete: boolean }>();

  const target = {
    target: { via: "local", environmentId: "env-move-obsolete" },
    api: {
      post: (path: string) => {
        if (path === "/api/layout/edit") return { json: () => editReply.promise };
        return { json: async () => serverCurrent };
      },
    },
  } as unknown as EnvironmentClient;

  const queryClient = createTestQueryClient();
  const localWrapper = ({ children }: { children: ReactNode }) => (
    <QueryClientProvider client={queryClient}>
      <WorkbenchFixture>{children}</WorkbenchFixture>
    </QueryClientProvider>
  );

  const { result } = renderHook(() => useLayout(target, "core-1"), { wrapper: localWrapper });
  await waitFor(() => expect(result.current.layout.data?.version).toBe(1));

  const rollbackEvents: { reason: string; cachedOrder: string[] }[] = [];
  let movePromise!: ReturnType<typeof result.current.movePane>;
  act(() => {
    movePromise = result.current.movePane(swapIntent, {
      onBeforeRollback: (reason) => {
        const cached = queryClient.getQueryData<{
          value?: { spaces?: { tabs?: { root?: LayoutNode }[] }[] };
        }>(["environment", "local:env-move-obsolete", "layout", "core-1"]);
        rollbackEvents.push({ reason, cachedOrder: rowChildIds(cached ?? {}) });
      },
    });
  });

  await waitFor(() => expect(rowChildIds(result.current.layout.data!)).toEqual(["p-b", "p-a"]));

  serverCurrent = obsoleteSnapshot;
  let outcome: Awaited<typeof movePromise> | undefined;
  await act(async () => {
    editReply.resolve({ snapshot: obsoleteSnapshot, obsolete: true });
    outcome = await movePromise;
  });

  expect(rollbackEvents).toEqual([{ reason: "obsolete", cachedOrder: ["p-a", "p-b"] }]);
  expect(outcome).toEqual({ kind: "obsolete", snapshot: obsoleteSnapshot, rolledBack: true });
  await waitFor(() => expect(rowChildIds(result.current.layout.data!)).toEqual(["p-a"]));
});

test("move-pane HTTP 400 rolls back, marks computer unsupported for the session, and emits upgrade notice only once (SIGO-438)", async () => {
  const initial = rowSnapshot(1, [blockNode("p-a", "t-a", 1), blockNode("p-b", "t-b", 1)]);
  let responseBody: Record<string, string> = { error: "unsupported_intent" };

  const target = {
    target: {
      via: "relay",
      service: new URL("https://layout.test"),
      environmentId: "env-legacy-400",
    },
    api: {
      post: (path: string) => {
        if (path !== "/api/layout/edit") return { json: async () => initial };
        return ky.post("http://localhost/unsupported", {
          retry: 0,
          fetch: async () =>
            new Response(JSON.stringify(responseBody), {
              status: 400,
              headers: { "Content-Type": "application/json" },
            }),
        });
      },
    },
  } as unknown as EnvironmentClient;

  const { result } = renderHook(
    () => ({
      layoutApi: useLayout(target, "core-1"),
      unsupportedThis: useMovePaneUnsupported("env-legacy-400"),
      unsupportedOther: useMovePaneUnsupported("env-other"),
    }),
    { wrapper },
  );

  await waitFor(() => expect(result.current.layoutApi.layout.data?.version).toBe(1));
  expect(result.current.unsupportedThis).toBe(false);
  expect(result.current.unsupportedOther).toBe(false);

  const rollbackReasons: string[] = [];
  let firstOutcome: Awaited<ReturnType<typeof result.current.layoutApi.movePane>> | undefined;
  await act(async () => {
    firstOutcome = await result.current.layoutApi.movePane(swapIntent, {
      onBeforeRollback: (reason) => rollbackReasons.push(reason),
    });
  });

  expect(firstOutcome).toMatchObject({
    kind: "unsupported",
    firstNotice: true,
    rolledBack: true,
  });
  expect(rollbackReasons).toEqual(["unsupported"]);
  expect(result.current.unsupportedThis).toBe(true);
  expect(result.current.unsupportedOther).toBe(false);
  await waitFor(() =>
    expect(rowChildIds(result.current.layoutApi.layout.data!)).toEqual(["p-a", "p-b"]),
  );

  // A subsequent 400 (even legacy invalid_request) for the same computer still rolls back but does not repeat the upgrade notice.
  responseBody = { error: "invalid_request" };
  let secondOutcome: Awaited<ReturnType<typeof result.current.layoutApi.movePane>> | undefined;
  await act(async () => {
    secondOutcome = await result.current.layoutApi.movePane(swapIntent);
  });
  expect(secondOutcome).toMatchObject({
    kind: "unsupported",
    firstNotice: false,
    rolledBack: true,
  });
  expect(result.current.unsupportedThis).toBe(true);
});

test("move-pane rolls back on 500 and network errors without marking computer unsupported (SIGO-438)", async () => {
  const initial = rowSnapshot(1, [blockNode("p-a", "t-a", 1), blockNode("p-b", "t-b", 1)]);
  let mode: "server_error" | "network_error" = "server_error";

  const target = {
    target: { via: "local", environmentId: "env-move-err" },
    api: {
      post: (path: string) => {
        if (path !== "/api/layout/edit") return { json: async () => initial };
        if (mode === "server_error") {
          return ky.post("http://localhost/error", {
            retry: 0,
            fetch: async () =>
              new Response(JSON.stringify({ error: "server_error" }), {
                status: 500,
                headers: { "Content-Type": "application/json" },
              }),
          });
        }
        return {
          json: async () => {
            throw new TypeError("Failed to fetch");
          },
        };
      },
    },
  } as unknown as EnvironmentClient;

  const { result } = renderHook(
    () => ({
      layoutApi: useLayout(target, "core-1"),
      unsupported: useMovePaneUnsupported("env-move-err"),
    }),
    { wrapper },
  );

  await waitFor(() => expect(result.current.layoutApi.layout.data?.version).toBe(1));

  const rollbackReasons: string[] = [];
  let error500: Awaited<ReturnType<typeof result.current.layoutApi.movePane>> | undefined;
  await act(async () => {
    error500 = await result.current.layoutApi.movePane(swapIntent, {
      onBeforeRollback: (reason) => rollbackReasons.push(reason),
    });
  });

  expect(error500).toMatchObject({ kind: "error", rolledBack: true });
  expect(rollbackReasons).toEqual(["error"]);
  expect(result.current.unsupported).toBe(false);
  await waitFor(() =>
    expect(rowChildIds(result.current.layoutApi.layout.data!)).toEqual(["p-a", "p-b"]),
  );

  mode = "network_error";
  let networkErr: Awaited<ReturnType<typeof result.current.layoutApi.movePane>> | undefined;
  await act(async () => {
    networkErr = await result.current.layoutApi.movePane(swapIntent, {
      onBeforeRollback: (reason) => rollbackReasons.push(reason),
    });
  });

  expect(networkErr).toMatchObject({ kind: "error", rolledBack: true });
  expect(rollbackReasons).toEqual(["error", "error"]);
  expect(result.current.unsupported).toBe(false);
  await waitFor(() =>
    expect(rowChildIds(result.current.layoutApi.layout.data!)).toEqual(["p-a", "p-b"]),
  );
});

test("move-pane rolls back to latest 409 conflict snapshot rather than stale pre-drag snapshot when retry fails (SIGO-438)", async () => {
  const initial = rowSnapshot(1, [blockNode("p-a", "t-a", 1), blockNode("p-b", "t-b", 1)]);
  const conflict = rowSnapshot(2, [
    blockNode("p-a", "t-a", 1),
    blockNode("p-b", "t-b", 1),
    blockNode("p-c", "t-c", 1),
  ]);
  let serverCurrent = initial;
  let attempts = 0;

  const target = {
    target: { via: "local", environmentId: "env-409-then-500" },
    api: {
      post: (path: string) => {
        if (path !== "/api/layout/edit") return { json: async () => serverCurrent };
        attempts += 1;
        if (attempts === 1) {
          serverCurrent = conflict;
          return ky.post("http://localhost/conflict", {
            retry: 0,
            fetch: async () =>
              new Response(JSON.stringify(conflict), {
                status: 409,
                headers: { "Content-Type": "application/json" },
              }),
          });
        }
        return ky.post("http://localhost/error", {
          retry: 0,
          fetch: async () =>
            new Response(JSON.stringify({ error: "server_error" }), {
              status: 500,
              headers: { "Content-Type": "application/json" },
            }),
        });
      },
    },
  } as unknown as EnvironmentClient;

  const { result } = renderHook(() => useLayout(target, "core-1"), { wrapper });
  await waitFor(() => expect(result.current.layout.data?.version).toBe(1));

  let outcome: Awaited<ReturnType<typeof result.current.movePane>> | undefined;
  await act(async () => {
    outcome = await result.current.movePane(swapIntent);
  });

  expect(attempts).toBe(2);
  expect(outcome).toMatchObject({ kind: "error", rolledBack: true });
  await waitFor(() => expect(result.current.layout.data?.version).toBe(2));
  expect(rowChildIds(result.current.layout.data!)).toEqual(["p-a", "p-b", "p-c"]);
});

test("non-move-pane intents do not apply speculative predictions while in flight (SIGO-438)", async () => {
  const initial = rowSnapshot(1, [blockNode("p-a", "t-a", 1), blockNode("p-b", "t-b", 1)]);
  const afterClose = rowSnapshot(2, [blockNode("p-b", "t-b", 1)]);
  let serverCurrent = initial;
  const editReply = deferred<{ snapshot: typeof afterClose; obsolete: boolean }>();

  const target = {
    target: { via: "local", environmentId: "env-other-intent" },
    api: {
      post: (path: string) => {
        if (path === "/api/layout/edit") return { json: () => editReply.promise };
        return { json: async () => serverCurrent };
      },
    },
  } as unknown as EnvironmentClient;

  const queryClient = createTestQueryClient();
  const localWrapper = ({ children }: { children: ReactNode }) => (
    <QueryClientProvider client={queryClient}>
      <WorkbenchFixture>{children}</WorkbenchFixture>
    </QueryClientProvider>
  );

  const { result } = renderHook(() => useLayout(target, "core-1"), { wrapper: localWrapper });
  await waitFor(() => expect(result.current.layout.data?.version).toBe(1));

  let closePromise!: Promise<unknown>;
  act(() => {
    closePromise = result.current.edit.mutateAsync({
      version: 1,
      intent: {
        kind: "close-pane",
        spaceId: "sp-1",
        tabId: "tb-1",
        paneId: "p-a",
        disposition: "keep",
      },
    });
  });

  // Cache stays untouched until the server answers for non-move-pane intents.
  const cachedPending = queryClient.getQueryData<{
    version?: number;
    value?: { spaces?: { tabs?: { root?: LayoutNode }[] }[] };
  }>(["environment", "local:env-other-intent", "layout", "core-1"]);
  expect(cachedPending?.version).toBe(1);
  expect(rowChildIds(cachedPending ?? {})).toEqual(["p-a", "p-b"]);

  serverCurrent = afterClose;
  await act(async () => {
    editReply.resolve({ snapshot: afterClose, obsolete: false });
    await closePromise;
  });
  await waitFor(() => expect(result.current.layout.data?.version).toBe(2));
  expect(rowChildIds(result.current.layout.data!)).toEqual(["p-b"]);
});

test("move-pane drop and rollback trigger CanvasStage.transitionPanes with pre-change rects and target root (SIGO-439)", async () => {
  const initial = rowSnapshot(1, [blockNode("p-a", "t-a", 1), blockNode("p-b", "t-b", 3)]);
  let serverCurrent = initial;
  const editReply = deferred<Response>();

  const target = {
    target: { via: "local", environmentId: "env-flip-wire" },
    api: {
      post: (path: string) => {
        if (path === "/api/layout/edit") {
          return ky.post("http://localhost/edit", {
            retry: 0,
            fetch: () => editReply.promise,
          });
        }
        return { json: async () => serverCurrent };
      },
    },
  } as unknown as EnvironmentClient;

  const queryClient = createTestQueryClient();
  const localWrapper = ({ children }: { children: ReactNode }) => (
    <QueryClientProvider client={queryClient}>
      <WorkbenchFixture>{children}</WorkbenchFixture>
    </QueryClientProvider>
  );

  const initialRects = new Map<string, Rect>([
    ["p-a", { x: 6, y: 6, width: 200, height: 400 }],
    ["p-b", { x: 212, y: 6, width: 600, height: 400 }],
  ]);
  const predictedRects = new Map<string, Rect>([
    ["p-b", { x: 6, y: 6, width: 200, height: 400 }],
    ["p-a", { x: 212, y: 6, width: 600, height: 400 }],
  ]);
  let activeRects = initialRects;

  const transitionCalls: Array<{
    tab: ReturnType<typeof tabKey>;
    fromRects: ReadonlyMap<string, Rect>;
    root: LayoutNode | undefined;
    cacheOrderAtCall: string[];
  }> = [];

  const mockStage = {
    tabGeometry: () => ({
      panes: activeRects,
      layout: { x: 6, y: 6, width: 806, height: 400 },
    }),
    transitionPanes: (
      tab: ReturnType<typeof tabKey>,
      fromRects: ReadonlyMap<string, Rect>,
      options?: { root?: LayoutNode },
    ) => {
      const cached = queryClient.getQueryData<{
        value?: { spaces?: { tabs?: { root?: LayoutNode }[] }[] };
      }>(["environment", "local:env-flip-wire", "layout", "core-1"]);
      transitionCalls.push({
        tab,
        fromRects,
        root: options?.root,
        cacheOrderAtCall: rowChildIds(cached ?? {}),
      });
      // Advance stage geometry to reflect the newly adopted target layout.
      activeRects = options?.root?.children?.[0]?.id === "p-b" ? predictedRects : initialRects;
    },
  } as unknown as Pick<CanvasStage, "tabGeometry" | "transitionPanes">;

  const { result } = renderHook(() => useLayout(target, "core-1"), { wrapper: localWrapper });
  await waitFor(() => expect(result.current.layout.data?.version).toBe(1));

  const key = tabKey("sp-1", "tb-1");
  let movePromise!: ReturnType<typeof result.current.movePane>;
  act(() => {
    movePromise = result.current.movePane(swapIntent, movePaneTransitionOptions(mockStage, key));
  });

  // Drop: transitionPanes was called synchronously BEFORE predicted layout hit the cache, with pre-drop rects + predicted root.
  expect(transitionCalls).toHaveLength(1);
  expect(transitionCalls[0]?.tab).toBe(key);
  expect(transitionCalls[0]?.fromRects).toEqual(initialRects);
  expect(transitionCalls[0]?.root?.children?.map((node) => node.id)).toEqual(["p-b", "p-a"]);
  expect(transitionCalls[0]?.cacheOrderAtCall).toEqual(["p-a", "p-b"]);

  // Server fails with 500: rollback calls transitionPanes synchronously BEFORE cache reverts, with predicted rects + authoritative root.
  await act(async () => {
    editReply.resolve(
      new Response(JSON.stringify({ error: "server_error" }), {
        status: 500,
        headers: { "Content-Type": "application/json" },
      }),
    );
    await movePromise;
  });

  expect(transitionCalls).toHaveLength(2);
  expect(transitionCalls[1]?.tab).toBe(key);
  expect(transitionCalls[1]?.fromRects).toEqual(predictedRects);
  expect(transitionCalls[1]?.root?.children?.map((node) => node.id)).toEqual(["p-a", "p-b"]);
  expect(transitionCalls[1]?.cacheOrderAtCall).toEqual(["p-a", "p-b"]);
  await waitFor(() => expect(rowChildIds(result.current.layout.data!)).toEqual(["p-a", "p-b"]));
});

test("obsolete move-pane rollback passes server authoritative root to transitionPanes while non-move edits never invoke it (SIGO-439)", async () => {
  const initial = rowSnapshot(1, [blockNode("p-a", "t-a", 1), blockNode("p-b", "t-b", 1)]);
  const obsoleteSnapshot = rowSnapshot(1, [blockNode("p-a", "t-a", 1), blockNode("p-c", "t-c", 1)]);
  const afterClose = rowSnapshot(2, [blockNode("p-c", "t-c", 1)]);
  let serverCurrent = initial;
  let editStep = 0;

  const target = {
    target: { via: "local", environmentId: "env-flip-obsolete" },
    api: {
      post: (path: string) => {
        if (path !== "/api/layout/edit") return { json: async () => serverCurrent };
        editStep += 1;
        if (editStep === 1) {
          serverCurrent = obsoleteSnapshot;
          return { json: async () => ({ snapshot: obsoleteSnapshot, obsolete: true }) };
        }
        serverCurrent = afterClose;
        return { json: async () => ({ snapshot: afterClose, obsolete: false }) };
      },
    },
  } as unknown as EnvironmentClient;

  const queryClient = createTestQueryClient();
  const localWrapper = ({ children }: { children: ReactNode }) => (
    <QueryClientProvider client={queryClient}>
      <WorkbenchFixture>{children}</WorkbenchFixture>
    </QueryClientProvider>
  );

  const rects = new Map<string, Rect>([
    ["p-a", { x: 6, y: 6, width: 400, height: 400 }],
    ["p-b", { x: 412, y: 6, width: 400, height: 400 }],
  ]);
  const transitionPanes = vi.fn();
  const mockStage = {
    tabGeometry: () => ({
      panes: rects,
      layout: { x: 6, y: 6, width: 806, height: 400 },
    }),
    transitionPanes,
  } as unknown as Pick<CanvasStage, "tabGeometry" | "transitionPanes">;

  const { result } = renderHook(() => useLayout(target, "core-1"), { wrapper: localWrapper });
  await waitFor(() => expect(result.current.layout.data?.version).toBe(1));

  const key = tabKey("sp-1", "tb-1");
  await act(async () => {
    await result.current.movePane(swapIntent, movePaneTransitionOptions(mockStage, key));
  });

  // 1st call: predicted drop, 2nd call: obsolete rollback with server authoritative root [p-a, p-c].
  expect(transitionPanes).toHaveBeenCalledTimes(2);
  const rollbackOptions = transitionPanes.mock.calls[1]?.[2] as { root?: LayoutNode } | undefined;
  expect(rollbackOptions?.root?.children?.map((node) => node.id)).toEqual(["p-a", "p-c"]);

  // Non-move layout edits (close-pane, split, resize) never call transitionPanes.
  transitionPanes.mockClear();
  await act(async () => {
    await result.current.edit.mutateAsync({
      version: 1,
      intent: {
        kind: "close-pane",
        spaceId: "sp-1",
        tabId: "tb-1",
        paneId: "p-a",
        disposition: "keep",
      },
    });
  });
  expect(transitionPanes).not.toHaveBeenCalled();
});

test("fallback poll at base version during in-flight move-pane prediction does not clobber predicted view (SIGO-438)", async () => {
  const initial = rowSnapshot(1, [blockNode("p-a", "t-a", 1), blockNode("p-b", "t-b", 3)]);
  const settled = rowSnapshot(2, [blockNode("p-b", "t-b", 1), blockNode("p-a", "t-a", 3)]);
  let serverCurrent = initial;
  let readCount = 0;
  const editReply = deferred<{ snapshot: typeof settled; obsolete: boolean }>();

  const target = {
    target: { via: "local", environmentId: "env-poll-race" },
    api: {
      post: (path: string) => {
        if (path === "/api/layout/edit") return { json: () => editReply.promise };
        readCount += 1;
        return { json: async () => serverCurrent };
      },
    },
  } as unknown as EnvironmentClient;

  const queryClient = createTestQueryClient();
  const localWrapper = ({ children }: { children: ReactNode }) => (
    <QueryClientProvider client={queryClient}>
      <WorkbenchFixture>{children}</WorkbenchFixture>
    </QueryClientProvider>
  );

  const { result } = renderHook(() => useLayout(target, "core-1"), { wrapper: localWrapper });
  await waitFor(() => expect(result.current.layout.data?.version).toBe(1));
  expect(readCount).toBe(1);

  let movePromise!: ReturnType<typeof result.current.movePane>;
  act(() => {
    movePromise = result.current.movePane(swapIntent);
  });
  await waitFor(() => expect(rowChildIds(result.current.layout.data!)).toEqual(["p-b", "p-a"]));

  // Simulate a 5s fallback poll returning the stale pre-edit base snapshot (version 1) while move-pane is still in flight.
  await act(async () => {
    await queryClient.refetchQueries(
      { queryKey: ["environment", "local:env-poll-race", "layout", "core-1"] },
      { throwOnError: true },
    );
  });
  expect(readCount).toBe(2);
  expect(result.current.layout.error).toBeNull();
  expect(
    rowChildIds(
      queryClient.getQueryData(["environment", "local:env-poll-race", "layout", "core-1"]) ?? {},
    ),
  ).toEqual(["p-a", "p-b"]);
  expect(rowChildIds(result.current.layout.data!)).toEqual(["p-b", "p-a"]);

  // Authoritative settlement replaces the predicted view cleanly.
  serverCurrent = settled;
  let outcome: Awaited<typeof movePromise> | undefined;
  await act(async () => {
    editReply.resolve({ snapshot: settled, obsolete: false });
    outcome = await movePromise;
  });
  expect(outcome).toEqual({ kind: "settled", snapshot: settled });
  await waitFor(() => expect(result.current.layout.data?.version).toBe(2));
  expect(rowChildIds(result.current.layout.data!)).toEqual(["p-b", "p-a"]);
});

test("watch event replacing an in-flight prediction invokes onBeforeRollback once with incoming authoritative root (SIGO-439)", async () => {
  const initial = rowSnapshot(1, [blockNode("p-a", "t-a", 1), blockNode("p-b", "t-b", 1)]);
  const externalWatch = rowSnapshot(2, [blockNode("p-c", "t-c", 1), blockNode("p-a", "t-a", 1)]);
  let serverCurrent = initial;
  const editReply = deferred<{ snapshot: typeof externalWatch; obsolete: boolean }>();
  const encoder = new TextEncoder();
  let pushEvent!: (line: string) => void;

  const target = {
    target: {
      via: "relay",
      service: new URL("https://layout.test"),
      environmentId: "env-watch-flip-rollback",
    },
    api: {
      post: (path: string) => {
        if (path === "/api/layout/watch") {
          return Promise.resolve(
            new Response(
              new ReadableStream<Uint8Array>({
                start(controller) {
                  pushEvent = (line) => controller.enqueue(encoder.encode(`${line}\n`));
                },
              }),
              { status: 200 },
            ),
          );
        }
        if (path === "/api/layout/edit") return { json: () => editReply.promise };
        return { json: async () => serverCurrent };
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
      useLayoutLive(target, "core-1");
      return useLayout(target, "core-1");
    },
    { wrapper: localWrapper },
  );

  await waitFor(() => expect(result.current.layout.data?.version).toBe(1));
  await waitFor(() => expect(pushEvent).toBeTypeOf("function"));

  const rollbackCalls: Array<{
    reason: string;
    cachedBefore: string[];
    incomingChildren: string[];
  }> = [];
  let movePromise!: ReturnType<typeof result.current.movePane>;
  act(() => {
    movePromise = result.current.movePane(swapIntent, {
      onBeforeRollback: (reason, rollbackRoot) => {
        const cached = queryClient.getQueryData<{
          value?: { spaces?: { tabs?: { root?: LayoutNode }[] }[] };
        }>([
          "environment",
          remoteEnvironmentKey({
            origin: "https://layout.test",
            environmentId: "env-watch-flip-rollback",
          }),
          "layout",
          "core-1",
        ]);
        rollbackCalls.push({
          reason,
          cachedBefore: rowChildIds(cached ?? {}),
          incomingChildren: rollbackRoot?.children?.map((node) => node.id) ?? [],
        });
      },
    });
  });

  await waitFor(() => expect(rowChildIds(result.current.layout.data!)).toEqual(["p-b", "p-a"]));

  // External watch update arrives BEFORE the obsolete HTTP receipt: fires onBeforeRollback before replacing the Workbench projection.
  serverCurrent = externalWatch;
  act(() => {
    pushEvent(
      JSON.stringify({
        kind: "snapshot",
        coreId: "core-1",
        snapshot: externalWatch,
      }),
    );
  });

  await waitFor(() => expect(result.current.layout.data?.version).toBe(2));
  expect(rowChildIds(result.current.layout.data!)).toEqual(["p-c", "p-a"]);
  expect(rollbackCalls).toEqual([
    {
      reason: "obsolete",
      cachedBefore: ["p-c", "p-a"],
      incomingChildren: ["p-c", "p-a"],
    },
  ]);

  // Later obsolete HTTP receipt must NOT invoke onBeforeRollback a second time.
  await act(async () => {
    editReply.resolve({ snapshot: externalWatch, obsolete: true });
    await movePromise;
  });
  expect(rollbackCalls).toHaveLength(1);
  unmount();
});

test("watch event matching our own in-flight prediction settles without triggering rollback (SIGO-439)", async () => {
  const initial = rowSnapshot(1, [blockNode("p-a", "t-a", 1), blockNode("p-b", "t-b", 1)]);
  const matchingWatch = rowSnapshot(2, [blockNode("p-b", "t-b", 1), blockNode("p-a", "t-a", 1)]);
  let serverCurrent = initial;
  const editReply = deferred<{ snapshot: typeof matchingWatch; obsolete: boolean }>();
  const encoder = new TextEncoder();
  let pushEvent!: (line: string) => void;

  const target = {
    target: {
      via: "relay",
      service: new URL("https://layout.test"),
      environmentId: "env-watch-match",
    },
    api: {
      post: (path: string) => {
        if (path === "/api/layout/watch") {
          return Promise.resolve(
            new Response(
              new ReadableStream<Uint8Array>({
                start(controller) {
                  pushEvent = (line) => controller.enqueue(encoder.encode(`${line}\n`));
                },
              }),
              { status: 200 },
            ),
          );
        }
        if (path === "/api/layout/edit") return { json: () => editReply.promise };
        return { json: async () => serverCurrent };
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
      useLayoutLive(target, "core-1");
      return useLayout(target, "core-1");
    },
    { wrapper: localWrapper },
  );

  await waitFor(() => expect(result.current.layout.data?.version).toBe(1));
  await waitFor(() => expect(pushEvent).toBeTypeOf("function"));

  const onBeforeRollback = vi.fn();
  let movePromise!: ReturnType<typeof result.current.movePane>;
  act(() => {
    movePromise = result.current.movePane(swapIntent, { onBeforeRollback });
  });

  await waitFor(() => expect(rowChildIds(result.current.layout.data!)).toEqual(["p-b", "p-a"]));

  serverCurrent = matchingWatch;
  act(() => {
    pushEvent(
      JSON.stringify({
        kind: "snapshot",
        coreId: "core-1",
        snapshot: matchingWatch,
      }),
    );
  });

  await waitFor(() => expect(result.current.layout.data?.version).toBe(2));
  expect(onBeforeRollback).not.toHaveBeenCalled();

  await act(async () => {
    editReply.resolve({ snapshot: matchingWatch, obsolete: false });
    await movePromise;
  });
  expect(onBeforeRollback).not.toHaveBeenCalled();
  unmount();
});

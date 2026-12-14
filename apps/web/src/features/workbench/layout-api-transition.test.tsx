import type { LayoutNode } from "@sigo/layout/contract";
import { remoteEnvironmentKey } from "@sigo/state/react";
import { createTestQueryClient } from "@sigo/state/testing";
import { QueryClientProvider } from "@tanstack/react-query";
import { act, renderHook, waitFor } from "@testing-library/react";
import ky from "ky";
import type { ReactNode } from "react";
import { afterEach, expect, test, vi } from "vitest";

import type { EnvironmentClient } from "../environment/environment-api.ts";
import { tabKey, type CanvasStage } from "./canvas-stage.ts";
import { useLayout, useLayoutLive } from "./layout-api.ts";
import type { Rect } from "./pane-layout.ts";
import {
  WorkbenchFixture,
  blockNode,
  deferred,
  rowChildIds,
  rowSnapshot,
  swapIntent,
} from "./testing/layout-api-helpers.tsx";
import { movePaneTransitionOptions } from "./use-pane-drag.ts";

const requests = vi.hoisted(() => [] as { coreId: unknown }[]);

vi.mock("../environment/environment-api.ts", async (original) => ({
  ...(await original<typeof import("../environment/environment-api.ts")>()),
  workbenchProof: async (client: { api: unknown }) => ({
    proof: {},
    lease: { client, api: client.api, session: undefined },
  }),
}));

afterEach(() => {
  requests.length = 0;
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

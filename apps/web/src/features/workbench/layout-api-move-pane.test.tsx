import type { LayoutNode } from "@sigo/layout/contract";
import { createTestQueryClient } from "@sigo/state/testing";
import { QueryClientProvider } from "@tanstack/react-query";
import { act, renderHook, waitFor } from "@testing-library/react";
import ky from "ky";
import type { ReactNode } from "react";
import { afterEach, expect, test, vi } from "vitest";

import type { EnvironmentClient } from "../environment/environment-api.ts";
import { useLayout, useLayoutLive, useMovePaneUnsupported } from "./layout-api.ts";
import {
  WorkbenchFixture,
  blockNode,
  deferred,
  rowChildIds,
  rowChildWeights,
  rowSnapshot,
  swapIntent,
  wrapper,
} from "./testing/layout-api-helpers.tsx";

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


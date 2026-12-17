import { DaemonRpcError, StatusCode } from "@sigo/daemon-protocol";
import type { LayoutNode, MovePaneIntent } from "@sigo/layout/contract";
import { createTestQueryClient } from "@sigo/state/testing";
import { QueryClientProvider } from "@tanstack/react-query";
import { act, renderHook, waitFor } from "@testing-library/react";
import { useState, type ReactNode } from "react";
import { expect, test } from "vitest";

import { useLayout, useLayoutLive, useMovePaneUnsupported } from "./layout-api.ts";
import { conflict as conflictReply, layoutComputer, settled } from "./testing/layout-computer.ts";
import { createWorkbenchStores, WorkbenchStoresProvider } from "./workbench-stores.tsx";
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
    content: {
      terminal,
    },
    ...(weight !== undefined && {
      size: {
        weight,
      },
    }),
  };
}
function rowChildIds(data: {
  value?: {
    spaces?: {
      tabs?: {
        root?: LayoutNode;
      }[];
    }[];
  } | null;
}) {
  return data.value?.spaces?.[0]?.tabs?.[0]?.root?.children?.map((node) => node.id) ?? [];
}
function rowChildWeights(data: {
  value?: {
    spaces?: {
      tabs?: {
        root?: LayoutNode;
      }[];
    }[];
  } | null;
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
  return {
    promise,
    resolve,
    reject,
  };
}
const swapIntent: MovePaneIntent = {
  kind: "move-pane",
  id: "11111111-1111-4111-8111-111111111111",
  spaceId: "sp-1",
  tabId: "tb-1",
  paneId: "p-a",
  target: {
    paneId: "p-b",
    zone: "center",
  },
};
test("move-pane presents an isolated prediction before the authoritative response (SIGO-438)", async () => {
  const initial = rowSnapshot(1, [blockNode("p-a", "t-a", 1), blockNode("p-b", "t-b", 3)]);
  const serverAuthoritative = rowSnapshot(2, [
    blockNode("p-b", "t-b", 1),
    blockNode("p-a", "t-a", 3),
    blockNode("p-c", "t-c", 2),
  ]);
  let serverCurrent = initial;
  const editReply = deferred<ReturnType<typeof settled>>();
  const { client: target } = layoutComputer({
    environmentId: "env-predict-ok",
    read: () => serverCurrent,
    edit: () => editReply.promise,
  });
  const queryClient = createTestQueryClient();
  const localWrapper = ({ children }: { children: ReactNode }) => (
    <QueryClientProvider client={queryClient}>
      <WorkbenchFixture>{children}</WorkbenchFixture>
    </QueryClientProvider>
  );
  const { result } = renderHook(() => useLayout(target, "core-1"), {
    wrapper: localWrapper,
  });
  await waitFor(() => expect(result.current.layout.data?.version).toBe(1));
  expect(rowChildIds(result.current.layout.data!)).toEqual(["p-a", "p-b"]);
  const beforePredictChildIds: string[][] = [];
  let movePromise!: ReturnType<typeof result.current.movePane>;
  act(() => {
    movePromise = result.current.movePane(swapIntent, {
      onBeforePredict: () => {
        const cached = queryClient.getQueryData<{
          value?: {
            spaces?: {
              tabs?: {
                root?: LayoutNode;
              }[];
            }[];
          };
        }>(["environment", "local:env-predict-ok", "layout", "core-1"]);
        beforePredictChildIds.push(rowChildIds(cached ?? {}));
      },
    });
  });

  // The origin renders its prediction while the shared cache remains authoritative.
  expect(beforePredictChildIds).toEqual([["p-a", "p-b"]]);
  const cachedImmediate = queryClient.getQueryData<{
    version?: number;
    value?: {
      spaces?: {
        tabs?: {
          root?: LayoutNode;
        }[];
      }[];
    };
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
    editReply.resolve(settled(serverAuthoritative));
    outcome = await movePromise;
  });
  expect(outcome).toEqual({
    kind: "settled",
    snapshot: serverAuthoritative,
  });
  await waitFor(() => expect(result.current.layout.data?.version).toBe(2));
  expect(rowChildIds(result.current.layout.data!)).toEqual(["p-b", "p-a", "p-c"]);
});
test("watch event overwrites predicted move-pane layout and subsequent error rollback does not revert newer watch snapshot (SIGO-438)", async () => {
  const initial = rowSnapshot(1, [blockNode("p-a", "t-a", 1), blockNode("p-b", "t-b", 1)]);
  const watchSnapshot = rowSnapshot(2, [blockNode("p-c", "t-c", 1), blockNode("p-a", "t-a", 1)]);
  let serverCurrent = initial;
  const editReply = deferred<ReturnType<typeof settled>>();
  const { client: target, push } = layoutComputer({
    environmentId: "env-watch-race",
    via: "relay",
    read: () => serverCurrent,
    edit: () => editReply.promise,
  });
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
    {
      wrapper: localWrapper,
    },
  );
  await waitFor(() => expect(result.current.layout.data?.version).toBe(1));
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
    push({ "core-1": watchSnapshot });
  });
  await waitFor(() => expect(result.current.layout.data?.version).toBe(2));
  expect(rowChildIds(result.current.layout.data!)).toEqual(["p-c", "p-a"]);

  // Now the in-flight mutation fails: rollback must NOT revert version 2 back to version 1.
  let outcome: Awaited<typeof movePromise> | undefined;
  await act(async () => {
    editReply.reject(new DaemonRpcError(StatusCode.INTERNAL, "", "Failed."));
    outcome = await movePromise;
  });
  expect(outcome).toMatchObject({
    kind: "error",
    rolledBack: false,
  });
  // Conflicting watch event triggered a single FLIP rollback to the incoming authoritative layout; the later error did not roll back again.
  expect(rollbackReasons).toEqual(["obsolete"]);
  expect(result.current.layout.data?.version).toBe(2);
  expect(rowChildIds(result.current.layout.data!)).toEqual(["p-c", "p-a"]);
  unmount();
});
test("move-pane replays on a version conflict without rolling back when retry succeeds (SIGO-438)", async () => {
  const initial = rowSnapshot(1, [blockNode("p-a", "t-a", 1), blockNode("p-b", "t-b", 1)]);
  const conflict = rowSnapshot(2, [
    blockNode("p-a", "t-a", 1),
    blockNode("p-b", "t-b", 1),
    blockNode("p-c", "t-c", 1),
  ]);
  const afterMove = rowSnapshot(3, [
    blockNode("p-b", "t-b", 1),
    blockNode("p-a", "t-a", 1),
    blockNode("p-c", "t-c", 1),
  ]);
  let serverCurrent = initial;
  const sentVersions: number[] = [];
  const { client: target } = layoutComputer({
    environmentId: "env-move-409",
    read: () => serverCurrent,
    edit({ version }) {
      sentVersions.push(version);
      serverCurrent = sentVersions.length === 1 ? conflict : afterMove;
      return sentVersions.length === 1 ? conflictReply(conflict) : settled(afterMove);
    },
  });
  const { result } = renderHook(() => useLayout(target, "core-1"), {
    wrapper,
  });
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
  expect(outcome).toEqual({
    kind: "settled",
    snapshot: afterMove,
  });
  await waitFor(() => expect(result.current.layout.data?.version).toBe(3));
  expect(rowChildIds(result.current.layout.data!)).toEqual(["p-b", "p-a", "p-c"]);
});
test("move-pane rolls back to authoritative snapshot and signals obsolete when server returns obsolete (SIGO-438)", async () => {
  const initial = rowSnapshot(1, [blockNode("p-a", "t-a", 1), blockNode("p-b", "t-b", 1)]);
  const obsoleteSnapshot = rowSnapshot(1, [blockNode("p-a", "t-a", 1)]);
  let serverCurrent = initial;
  const editReply = deferred<ReturnType<typeof settled>>();
  const { client: target } = layoutComputer({
    environmentId: "env-move-obsolete",
    read: () => serverCurrent,
    edit: () => editReply.promise,
  });
  const queryClient = createTestQueryClient();
  const localWrapper = ({ children }: { children: ReactNode }) => (
    <QueryClientProvider client={queryClient}>
      <WorkbenchFixture>{children}</WorkbenchFixture>
    </QueryClientProvider>
  );
  const { result } = renderHook(() => useLayout(target, "core-1"), {
    wrapper: localWrapper,
  });
  await waitFor(() => expect(result.current.layout.data?.version).toBe(1));
  const rollbackEvents: {
    reason: string;
    cachedOrder: string[];
  }[] = [];
  let movePromise!: ReturnType<typeof result.current.movePane>;
  act(() => {
    movePromise = result.current.movePane(swapIntent, {
      onBeforeRollback: (reason) => {
        const cached = queryClient.getQueryData<{
          value?: {
            spaces?: {
              tabs?: {
                root?: LayoutNode;
              }[];
            }[];
          };
        }>(["environment", "local:env-move-obsolete", "layout", "core-1"]);
        rollbackEvents.push({
          reason,
          cachedOrder: rowChildIds(cached ?? {}),
        });
      },
    });
  });
  await waitFor(() => expect(rowChildIds(result.current.layout.data!)).toEqual(["p-b", "p-a"]));
  serverCurrent = obsoleteSnapshot;
  let outcome: Awaited<typeof movePromise> | undefined;
  await act(async () => {
    editReply.resolve(settled(obsoleteSnapshot, true));
    outcome = await movePromise;
  });
  expect(rollbackEvents).toEqual([
    {
      reason: "obsolete",
      cachedOrder: ["p-a", "p-b"],
    },
  ]);
  expect(outcome).toEqual({
    kind: "obsolete",
    snapshot: obsoleteSnapshot,
    rolledBack: true,
  });
  await waitFor(() => expect(rowChildIds(result.current.layout.data!)).toEqual(["p-a"]));
});
test("a refused move-pane rolls back, marks computer unsupported for the session, and emits upgrade notice only once (SIGO-438)", async () => {
  const initial = rowSnapshot(1, [blockNode("p-a", "t-a", 1), blockNode("p-b", "t-b", 1)]);
  let refusal = new DaemonRpcError(StatusCode.INVALID_ARGUMENT, "unsupported_intent", "Refused.");
  const { client: target } = layoutComputer({
    environmentId: "env-legacy-400",
    via: "relay",
    read: () => initial,
    edit() {
      throw refusal;
    },
  });
  const { result } = renderHook(
    () => ({
      layoutApi: useLayout(target, "core-1"),
      unsupportedThis: useMovePaneUnsupported("env-legacy-400"),
      unsupportedOther: useMovePaneUnsupported("env-other"),
    }),
    {
      wrapper,
    },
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

  // A later refusal (even invalid_request) for the same computer still rolls back but does not repeat the upgrade notice.
  refusal = new DaemonRpcError(StatusCode.INVALID_ARGUMENT, "invalid_request", "Refused.");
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
test("move-pane rolls back on server and network errors without marking computer unsupported (SIGO-438)", async () => {
  const initial = rowSnapshot(1, [blockNode("p-a", "t-a", 1), blockNode("p-b", "t-b", 1)]);
  let failure: Error = new DaemonRpcError(StatusCode.INTERNAL, "", "Failed.");
  const { client: target } = layoutComputer({
    environmentId: "env-move-err",
    read: () => initial,
    edit() {
      throw failure;
    },
  });
  const { result } = renderHook(
    () => ({
      layoutApi: useLayout(target, "core-1"),
      unsupported: useMovePaneUnsupported("env-move-err"),
    }),
    {
      wrapper,
    },
  );
  await waitFor(() => expect(result.current.layoutApi.layout.data?.version).toBe(1));
  const rollbackReasons: string[] = [];
  let serverError: Awaited<ReturnType<typeof result.current.layoutApi.movePane>> | undefined;
  await act(async () => {
    serverError = await result.current.layoutApi.movePane(swapIntent, {
      onBeforeRollback: (reason) => rollbackReasons.push(reason),
    });
  });
  expect(serverError).toMatchObject({
    kind: "error",
    rolledBack: true,
  });
  expect(rollbackReasons).toEqual(["error"]);
  expect(result.current.unsupported).toBe(false);
  await waitFor(() =>
    expect(rowChildIds(result.current.layoutApi.layout.data!)).toEqual(["p-a", "p-b"]),
  );
  failure = new Error("Stream reset.");
  let networkErr: Awaited<ReturnType<typeof result.current.layoutApi.movePane>> | undefined;
  await act(async () => {
    networkErr = await result.current.layoutApi.movePane(swapIntent, {
      onBeforeRollback: (reason) => rollbackReasons.push(reason),
    });
  });
  expect(networkErr).toMatchObject({
    kind: "error",
    rolledBack: true,
  });
  expect(rollbackReasons).toEqual(["error", "error"]);
  expect(result.current.unsupported).toBe(false);
  await waitFor(() =>
    expect(rowChildIds(result.current.layoutApi.layout.data!)).toEqual(["p-a", "p-b"]),
  );
});
test("move-pane rolls back to latest conflict snapshot rather than stale pre-drag snapshot when retry fails (SIGO-438)", async () => {
  const initial = rowSnapshot(1, [blockNode("p-a", "t-a", 1), blockNode("p-b", "t-b", 1)]);
  const conflict = rowSnapshot(2, [
    blockNode("p-a", "t-a", 1),
    blockNode("p-b", "t-b", 1),
    blockNode("p-c", "t-c", 1),
  ]);
  let serverCurrent = initial;
  let attempts = 0;
  const { client: target } = layoutComputer({
    environmentId: "env-409-then-500",
    read: () => serverCurrent,
    edit() {
      attempts += 1;
      if (attempts > 1) throw new DaemonRpcError(StatusCode.INTERNAL, "", "Failed.");
      serverCurrent = conflict;
      return conflictReply(conflict);
    },
  });
  const { result } = renderHook(() => useLayout(target, "core-1"), {
    wrapper,
  });
  await waitFor(() => expect(result.current.layout.data?.version).toBe(1));
  let outcome: Awaited<ReturnType<typeof result.current.movePane>> | undefined;
  await act(async () => {
    outcome = await result.current.movePane(swapIntent);
  });
  expect(attempts).toBe(2);
  expect(outcome).toMatchObject({
    kind: "error",
    rolledBack: true,
  });
  await waitFor(() => expect(result.current.layout.data?.version).toBe(2));
  expect(rowChildIds(result.current.layout.data!)).toEqual(["p-a", "p-b", "p-c"]);
});

import { DaemonRpcError, StatusCode } from "@sigo/daemon-protocol";
import { LayoutEditRefused } from "@sigo/layout/client";
import type { LayoutNode, MovePaneIntent } from "@sigo/layout/contract";
import { remoteEnvironmentKey } from "@sigo/state/react";
import { createTestQueryClient } from "@sigo/state/testing";
import { QueryClientProvider } from "@tanstack/react-query";
import { act, renderHook, waitFor } from "@testing-library/react";
import { useState, type ReactNode } from "react";
import { expect, test, vi } from "vitest";

import { tabKey, type CanvasStage } from "./canvas-stage.ts";
import {
  directCreateErrorMessage,
  LayoutWriteOutcomeUnknown,
  LayoutWriteUnsent,
  useLayout,
  useLayoutLive,
} from "./layout-api.ts";
import type { Rect } from "./pane-layout.ts";
import { layoutComputer, settled } from "./testing/layout-computer.ts";
import { movePaneTransitionOptions } from "./use-pane-drag.ts";
import { createWorkbenchStores, WorkbenchStoresProvider } from "./workbench-stores.tsx";
function WorkbenchFixture({ children }: { children: ReactNode }) {
  const [stores] = useState(createWorkbenchStores);
  return <WorkbenchStoresProvider stores={stores}>{children}</WorkbenchStoresProvider>;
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
test("move-pane drop and rollback trigger CanvasStage.transitionPanes with pre-change rects and target root (SIGO-439)", async () => {
  const initial = rowSnapshot(1, [blockNode("p-a", "t-a", 1), blockNode("p-b", "t-b", 3)]);
  let serverCurrent = initial;
  const editReply = deferred<ReturnType<typeof settled>>();
  const { client: target } = layoutComputer({
    environmentId: "env-flip-wire",
    read: () => serverCurrent,
    edit: () => editReply.promise,
  });
  const queryClient = createTestQueryClient();
  const localWrapper = ({ children }: { children: ReactNode }) => (
    <QueryClientProvider client={queryClient}>
      <WorkbenchFixture>{children}</WorkbenchFixture>
    </QueryClientProvider>
  );
  const initialRects = new Map<string, Rect>([
    [
      "p-a",
      {
        x: 6,
        y: 6,
        width: 200,
        height: 400,
      },
    ],
    [
      "p-b",
      {
        x: 212,
        y: 6,
        width: 600,
        height: 400,
      },
    ],
  ]);
  const predictedRects = new Map<string, Rect>([
    [
      "p-b",
      {
        x: 6,
        y: 6,
        width: 200,
        height: 400,
      },
    ],
    [
      "p-a",
      {
        x: 212,
        y: 6,
        width: 600,
        height: 400,
      },
    ],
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
      layout: {
        x: 6,
        y: 6,
        width: 806,
        height: 400,
      },
    }),
    transitionPanes: (
      tab: ReturnType<typeof tabKey>,
      fromRects: ReadonlyMap<string, Rect>,
      options?: {
        root?: LayoutNode;
      },
    ) => {
      const cached = queryClient.getQueryData<{
        value?: {
          spaces?: {
            tabs?: {
              root?: LayoutNode;
            }[];
          }[];
        };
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
  const { result } = renderHook(() => useLayout(target, "core-1"), {
    wrapper: localWrapper,
  });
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

  // Server fails: rollback calls transitionPanes synchronously BEFORE cache reverts, with predicted rects + authoritative root.
  await act(async () => {
    editReply.reject(new DaemonRpcError(StatusCode.INTERNAL, "", "Failed."));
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
  const { client: target } = layoutComputer({
    environmentId: "env-flip-obsolete",
    read: () => serverCurrent,
    edit() {
      editStep += 1;
      serverCurrent = editStep === 1 ? obsoleteSnapshot : afterClose;
      return settled(serverCurrent, editStep === 1);
    },
  });
  const queryClient = createTestQueryClient();
  const localWrapper = ({ children }: { children: ReactNode }) => (
    <QueryClientProvider client={queryClient}>
      <WorkbenchFixture>{children}</WorkbenchFixture>
    </QueryClientProvider>
  );
  const rects = new Map<string, Rect>([
    [
      "p-a",
      {
        x: 6,
        y: 6,
        width: 400,
        height: 400,
      },
    ],
    [
      "p-b",
      {
        x: 412,
        y: 6,
        width: 400,
        height: 400,
      },
    ],
  ]);
  const transitionPanes = vi.fn();
  const mockStage = {
    tabGeometry: () => ({
      panes: rects,
      layout: {
        x: 6,
        y: 6,
        width: 806,
        height: 400,
      },
    }),
    transitionPanes,
  } as unknown as Pick<CanvasStage, "tabGeometry" | "transitionPanes">;
  const { result } = renderHook(() => useLayout(target, "core-1"), {
    wrapper: localWrapper,
  });
  await waitFor(() => expect(result.current.layout.data?.version).toBe(1));
  const key = tabKey("sp-1", "tb-1");
  await act(async () => {
    await result.current.movePane(swapIntent, movePaneTransitionOptions(mockStage, key));
  });

  // 1st call: predicted drop, 2nd call: obsolete rollback with server authoritative root [p-a, p-c].
  expect(transitionPanes).toHaveBeenCalledTimes(2);
  const rollbackOptions = transitionPanes.mock.calls[1]?.[2] as
    | {
        root?: LayoutNode;
      }
    | undefined;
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
  const afterMove = rowSnapshot(2, [blockNode("p-b", "t-b", 1), blockNode("p-a", "t-a", 3)]);
  let serverCurrent = initial;
  const editReply = deferred<ReturnType<typeof settled>>();
  const { client: target, reads } = layoutComputer({
    environmentId: "env-poll-race",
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
  expect(reads).toHaveLength(1);
  let movePromise!: ReturnType<typeof result.current.movePane>;
  act(() => {
    movePromise = result.current.movePane(swapIntent);
  });
  await waitFor(() => expect(rowChildIds(result.current.layout.data!)).toEqual(["p-b", "p-a"]));

  // Simulate a 5s fallback poll returning the stale pre-edit base snapshot (version 1) while move-pane is still in flight.
  await act(async () => {
    await queryClient.refetchQueries(
      {
        queryKey: ["environment", "local:env-poll-race", "layout", "core-1"],
      },
      {
        throwOnError: true,
      },
    );
  });
  expect(reads).toHaveLength(2);
  expect(result.current.layout.error).toBeNull();
  expect(
    rowChildIds(
      queryClient.getQueryData(["environment", "local:env-poll-race", "layout", "core-1"]) ?? {},
    ),
  ).toEqual(["p-a", "p-b"]);
  expect(rowChildIds(result.current.layout.data!)).toEqual(["p-b", "p-a"]);

  // Authoritative settlement replaces the predicted view cleanly.
  serverCurrent = afterMove;
  let outcome: Awaited<typeof movePromise> | undefined;
  await act(async () => {
    editReply.resolve(settled(afterMove));
    outcome = await movePromise;
  });
  expect(outcome).toEqual({
    kind: "settled",
    snapshot: afterMove,
  });
  await waitFor(() => expect(result.current.layout.data?.version).toBe(2));
  expect(rowChildIds(result.current.layout.data!)).toEqual(["p-b", "p-a"]);
});
test("watch event replacing an in-flight prediction invokes onBeforeRollback once with incoming authoritative root (SIGO-439)", async () => {
  const initial = rowSnapshot(1, [blockNode("p-a", "t-a", 1), blockNode("p-b", "t-b", 1)]);
  const externalWatch = rowSnapshot(2, [blockNode("p-c", "t-c", 1), blockNode("p-a", "t-a", 1)]);
  let serverCurrent = initial;
  const editReply = deferred<ReturnType<typeof settled>>();
  const { client: target, push } = layoutComputer({
    environmentId: "env-watch-flip-rollback",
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
          value?: {
            spaces?: {
              tabs?: {
                root?: LayoutNode;
              }[];
            }[];
          };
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

  // External watch update arrives BEFORE the obsolete receipt: fires onBeforeRollback before replacing the Workbench projection.
  serverCurrent = externalWatch;
  act(() => {
    push({ "core-1": externalWatch });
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

  // Later obsolete receipt must NOT invoke onBeforeRollback a second time.
  await act(async () => {
    editReply.resolve(settled(externalWatch, true));
    await movePromise;
  });
  expect(rollbackCalls).toHaveLength(1);
  unmount();
});
test("watch event matching our own in-flight prediction settles without triggering rollback (SIGO-439)", async () => {
  const initial = rowSnapshot(1, [blockNode("p-a", "t-a", 1), blockNode("p-b", "t-b", 1)]);
  const matchingWatch = rowSnapshot(2, [blockNode("p-b", "t-b", 1), blockNode("p-a", "t-a", 1)]);
  let serverCurrent = initial;
  const editReply = deferred<ReturnType<typeof settled>>();
  const { client: target, push } = layoutComputer({
    environmentId: "env-watch-match",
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
  const onBeforeRollback = vi.fn();
  let movePromise!: ReturnType<typeof result.current.movePane>;
  act(() => {
    movePromise = result.current.movePane(swapIntent, {
      onBeforeRollback,
    });
  });
  await waitFor(() => expect(rowChildIds(result.current.layout.data!)).toEqual(["p-b", "p-a"]));
  serverCurrent = matchingWatch;
  act(() => {
    push({ "core-1": matchingWatch });
  });
  await waitFor(() => expect(result.current.layout.data?.version).toBe(2));
  expect(onBeforeRollback).not.toHaveBeenCalled();
  await act(async () => {
    editReply.resolve(settled(matchingWatch));
    await movePromise;
  });
  expect(onBeforeRollback).not.toHaveBeenCalled();
  unmount();
});

test("directCreateErrorMessage maps direct new-tab errors without falling back to a dialog", () => {
  expect(
    directCreateErrorMessage("tab", new LayoutEditRefused("invalid", "unsupported_intent")),
  ).toEqual({
    message: "This computer's Sigo version does not support direct new tabs.",
    outcomeUnknown: false,
  });
  expect(
    directCreateErrorMessage("tab", new LayoutEditRefused("denied", "control_denied")),
  ).toEqual({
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

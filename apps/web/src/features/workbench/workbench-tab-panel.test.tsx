import { createDaemonRpcSession } from "@sigo/daemon-protocol";
import { ENVIRONMENT_STREAM_PATH, type EnvironmentStreamEvent } from "@sigo/environment/contract";
import type { LayoutNode } from "@sigo/layout/contract";
import { createTestQueryClient } from "@sigo/state/testing";
import type { TerminalRenderer, TerminalRendererSurface } from "@sigo/terminal-renderer/client";
import { QueryClientProvider } from "@tanstack/react-query";
import {
  createMemoryHistory,
  createRootRoute,
  createRouter,
  RouterProvider,
} from "@tanstack/react-router";
import { act, render, screen, waitFor } from "@testing-library/react";
import ky from "ky";
import { useState } from "react";
import { afterEach, describe, expect, test, vi } from "vitest";

import type { EnvironmentClient } from "../environment/environment-api.ts";
import {
  resetEnvironmentProjectionStores,
  useEnvironmentTopology,
} from "../environment/environment-projection.ts";
import { CanvasStage } from "./canvas-stage.ts";
import { resolveWorkbench, WorkbenchContext } from "./workbench-context.ts";
import { createWorkbenchStores, WorkbenchStoresProvider } from "./workbench-stores.tsx";
import { PaneActions, WorkbenchTabPanel } from "./workbench-tab-panel.tsx";

/** Client for fixtures whose subject never issues a typed RPC. */
const noRpc = createDaemonRpcSession({
  open() {
    throw new Error("Unexpected RPC.");
  },
  isGateError: () => false,
}).rpc;

function createMockRenderer(): TerminalRenderer {
  return {
    attach: vi.fn(),
    configure: vi.fn(),
    overlay: vi.fn(),
    attachScreen: vi.fn(),
    putKittyImage: vi.fn(),
    status: Promise.resolve({ kind: "ready" }),
    whenRendered: () => Promise.reject(new Error("unused")),
    readText: () => Promise.resolve(""),
    observePresented: () => () => undefined,
    noteInput: vi.fn(),
    dispose: vi.fn(),
  };
}

function createMockStage(): CanvasStage {
  const renderer = createMockRenderer();
  let seq = 0;
  const surface: TerminalRendererSurface = {
    attach: vi.fn(),
    setParked: vi.fn(),
    createRenderer: () => renderer,
    setChromeTokens: vi.fn(),
    layout: () => {
      seq += 1;
      return seq;
    },
    whenPresented: () => Promise.resolve({ seq, drawMs: 0 }),
    dispose: vi.fn(),
  };
  const host = document.createElement("div");
  document.body.append(host);
  return new CanvasStage(host, surface);
}

function makeStreamResponse(
  onStart: (push: (event: EnvironmentStreamEvent) => void, close: () => void) => void,
) {
  const encoder = new TextEncoder();
  const stream = new ReadableStream<Uint8Array>({
    start(controller) {
      onStart(
        (event) => controller.enqueue(encoder.encode(`${JSON.stringify(event)}\n`)),
        () => controller.close(),
      );
    },
  });
  return new Response(stream, {
    status: 200,
    headers: { "Content-Type": "application/x-ndjson" },
  });
}

function stubRelativeRequest() {
  const NodeRequest = Request;
  vi.stubGlobal(
    "Request",
    class extends NodeRequest {
      constructor(input: RequestInfo | URL, init?: RequestInit) {
        super(typeof input === "string" ? new URL(input, window.location.href) : input, init);
      }
    },
  );
}

function readPanelCommits(): Map<string, number> {
  return (Reflect.get(window, "sigoPanelCommits") as Map<string, number> | undefined) ?? new Map();
}

describe("WorkbenchTabPanel per-pane terminal subscription isolation", () => {
  afterEach(() => {
    resetEnvironmentProjectionStores();
    vi.unstubAllGlobals();
    document.body.innerHTML = "";
  });

  test("skips background and sibling tab panel commits on single-terminal updates and mounts frame 0 synchronously without empty-state flash", async () => {
    stubRelativeRequest();
    const streams: {
      push: (event: EnvironmentStreamEvent) => void;
      close: () => void;
    }[] = [];

    const mockFetch: typeof fetch = async (input) => {
      const url = typeof input === "string" ? input : input instanceof URL ? input.href : input.url;
      const pathname = new URL(url, "http://localhost").pathname;
      if (pathname !== ENVIRONMENT_STREAM_PATH) {
        return new Response(JSON.stringify({ error: "unexpected" }), { status: 500 });
      }
      return makeStreamResponse((push, close) => {
        streams.push({ push, close });
      });
    };

    const baseWorkbench = resolveWorkbench({
      host: undefined,
      localEnvironmentId: "env-local",
      service: undefined,
      environmentId: "env-local",
    });
    if (!baseWorkbench) throw new Error("Expected local workbench fixture");

    const client: EnvironmentClient = {
      target: baseWorkbench.client.target,
      rpc: noRpc,
      connection: baseWorkbench.client.connection,
      channel: baseWorkbench.client.channel,
      api: ky.create({ retry: 0, timeout: false, fetch: mockFetch }),
    };
    const workbench = { ...baseWorkbench, client };
    const stage = createMockStage();
    const actions = new PaneActions();

    const foregroundTab: { id: string; root: LayoutNode } = {
      id: "tab-1",
      root: {
        type: "row",
        id: "split-1",
        children: [
          { type: "block", id: "pane-1", content: { terminal: "t1" } },
          { type: "block", id: "pane-2", content: { terminal: "t2" } },
        ],
      },
    };
    const backgroundTab: { id: string; root: LayoutNode } = {
      id: "tab-2",
      root: { type: "block", id: "pane-3", content: { terminal: "t3" } },
    };
    const lateTab: { id: string; root: LayoutNode } = {
      id: "tab-3",
      root: { type: "block", id: "pane-4", content: { terminal: "t4" } },
    };

    let setShowLateTab: ((next: boolean) => void) | undefined;

    function Harness() {
      const [showLateTab, updateShowLateTab] = useState(false);
      setShowLateTab = updateShowLateTab;
      const topology = useEnvironmentTopology(client, false, true);
      if (!topology.projection) return <span data-testid="loading">loading</span>;
      return (
        <div>
          <WorkbenchTabPanel
            environmentId="env-local"
            coreId="core-1"
            spaceId="space-1"
            tab={foregroundTab}
            stage={stage}
            layoutVersion={1}
            visible
            live={false}
            focused="pane-1"
            expanded={undefined}
            canZoom
            adjustable
            splitPreview={undefined}
            disabled={false}
            repository={undefined}
            recoveries={0}
            machine={undefined}
            machineRecoveries={0}
            actions={actions}
          />
          <WorkbenchTabPanel
            environmentId="env-local"
            coreId="core-1"
            spaceId="space-2"
            tab={backgroundTab}
            stage={stage}
            layoutVersion={1}
            visible={false}
            live={false}
            focused={undefined}
            expanded={undefined}
            canZoom={false}
            adjustable={false}
            splitPreview={undefined}
            disabled={false}
            repository={undefined}
            recoveries={0}
            machine={undefined}
            machineRecoveries={0}
            actions={actions}
          />
          {showLateTab && (
            <WorkbenchTabPanel
              environmentId="env-local"
              coreId="core-1"
              spaceId="space-3"
              tab={lateTab}
              stage={stage}
              layoutVersion={1}
              visible={false}
              live={false}
              focused={undefined}
              expanded={undefined}
              canZoom={false}
              adjustable={false}
              splitPreview={undefined}
              disabled={false}
              repository={undefined}
              recoveries={0}
              machine={undefined}
              machineRecoveries={0}
              actions={actions}
            />
          )}
        </div>
      );
    }

    const queryClient = createTestQueryClient();
    const rootRoute = createRootRoute({
      component: () => (
        <QueryClientProvider client={queryClient}>
          <WorkbenchContext value={workbench}>
            <Harness />
          </WorkbenchContext>
        </QueryClientProvider>
      ),
    });
    const router = createRouter({
      routeTree: rootRoute,
      history: createMemoryHistory({ initialEntries: ["/"] }),
    });
    await router.load();
    const stores = createWorkbenchStores();
    render(
      <WorkbenchStoresProvider stores={stores}>
        <RouterProvider router={router} />
      </WorkbenchStoresProvider>,
    );

    await waitFor(() => expect(streams).toHaveLength(1));
    streams[0]!.push({
      kind: "snapshot",
      revision: 1,
      generation: 1,
      reason: "initial",
      localCore: {
        state: "connected",
        generation: 1,
        freshness: "fresh",
        lastSyncedAt: 1_000,
      },
      machines: [],
      directory: {
        environmentId: "env-local",
        name: "Local Mac",
        freshness: "fresh",
        coreStatus: {
          state: "connected",
          generation: 1,
          freshness: "fresh",
          lastSyncedAt: 1_000,
        },
        cores: [
          {
            coreId: "core-1",
            name: "Default core",
            freshness: "fresh",
            terminals: [
              { address: "t1", name: null, title: "shell-1", state: "live" },
              {
                address: "t2",
                name: null,
                title: "build-job",
                state: "finished",
                exitCode: 2,
                finishedAt: Date.now() - 60_000,
              },
              { address: "t3", name: null, title: "bg-agent", state: "live" },
              {
                address: "t4",
                name: null,
                title: "done-script",
                state: "finished",
                exitCode: 0,
                finishedAt: Date.now() - 120_000,
              },
            ],
          },
        ],
      },
    });

    await waitFor(() => expect(screen.queryByTestId("loading")).toBeNull());
    expect(document.body.textContent).not.toContain("Terminal unavailable");
    expect(
      document.querySelector('[data-layout-pane="pane-1"] [data-slot="pane-title"]'),
    ).toHaveTextContent("shell-1");
    expect(
      document.querySelector('[data-layout-pane="pane-2"] [data-slot="pane-exit"]'),
    ).toHaveTextContent("Process exited · code 2");
    expect(
      document.querySelector('[data-layout-pane="pane-3"] [data-slot="pane-title"]'),
    ).toHaveTextContent("bg-agent");

    // Mount a brand-new tab panel synchronously against the already-populated external store:
    // frame 0 immediately has the exited terminal footer and `data-pane-chrome="exit"` with zero empty-state flash.
    act(() => {
      setShowLateTab?.(true);
    });
    const lateCard = document.querySelector('[data-layout-pane="pane-4"] [data-slot="pane-card"]');
    expect(lateCard).toHaveAttribute("data-pane-chrome", "exit");
    expect(
      document.querySelector('[data-layout-pane="pane-4"] [data-slot="pane-exit"]'),
    ).toHaveTextContent("Process exited · code 0");
    expect(document.body.textContent).not.toContain("Terminal unavailable");

    const fgCommitsBefore = readPanelCommits().get("space-1:tab-1") ?? 0;
    const bgCommitsBefore = readPanelCommits().get("space-2:tab-2") ?? 0;
    const lateCommitsBefore = readPanelCommits().get("space-3:tab-3") ?? 0;
    expect(fgCommitsBefore).toBeGreaterThan(0);
    expect(bgCommitsBefore).toBeGreaterThan(0);

    // Push single-terminal title updates on foreground t1 and background t3:
    // target panes update immediately, while ALL mounted WorkbenchTabPanel commit counts stay completely unchanged (0 panel commits!).
    streams[0]!.push({
      kind: "delta",
      revision: 2,
      generation: 1,
      coreId: "core-1",
      freshness: "fresh",
      upserts: [{ address: "t1", name: null, title: "nvim-1", state: "live" }],
    });
    streams[0]!.push({
      kind: "delta",
      revision: 3,
      generation: 1,
      coreId: "core-1",
      freshness: "fresh",
      upserts: [{ address: "t3", name: null, title: "bg-agent-updated", state: "live" }],
    });

    await waitFor(() => {
      expect(
        document.querySelector('[data-layout-pane="pane-1"] [data-slot="pane-title"]'),
      ).toHaveTextContent("nvim-1");
      expect(
        document.querySelector('[data-layout-pane="pane-3"] [data-slot="pane-title"]'),
      ).toHaveTextContent("bg-agent-updated");
    });

    expect(readPanelCommits().get("space-1:tab-1")).toBe(fgCommitsBefore);
    expect(readPanelCommits().get("space-2:tab-2")).toBe(bgCommitsBefore);
    expect(readPanelCommits().get("space-3:tab-3")).toBe(lateCommitsBefore);

    stage.dispose();
  });

  test("registers zero clock timers for online panes and refreshes relative time at minute boundaries when a Machine target is offline", async () => {
    vi.useFakeTimers();
    const setIntervalSpy = vi.spyOn(globalThis, "setInterval");
    const setTimeoutSpy = vi.spyOn(globalThis, "setTimeout");
    // The clock wakes on the next wall-clock minute boundary: e.g. 10_000_000 (40s into its minute) waits 20s.
    const minuteAlignedDelay = (ms: number | undefined) =>
      ms !== undefined && ms > 1_000 && (Date.now() + ms) % 60_000 === 0;
    const baseNow = 10_000_000;
    vi.setSystemTime(baseNow);
    stubRelativeRequest();

    let pushStream: ((event: EnvironmentStreamEvent) => void) | undefined;
    const mockFetch: typeof fetch = async () =>
      makeStreamResponse((push) => {
        pushStream = push;
      });

    const baseWorkbench = resolveWorkbench({
      host: undefined,
      localEnvironmentId: "env-local",
      service: undefined,
      environmentId: "env-local",
    });
    if (!baseWorkbench) throw new Error("Expected local workbench fixture");
    const client: EnvironmentClient = {
      target: baseWorkbench.client.target,
      rpc: noRpc,
      connection: baseWorkbench.client.connection,
      channel: baseWorkbench.client.channel,
      api: ky.create({ retry: 0, timeout: false, fetch: mockFetch }),
    };
    const workbench = { ...baseWorkbench, client };
    const stage = createMockStage();
    const actions = new PaneActions();
    const tab = {
      id: "tab-m1",
      root: { type: "block" as const, id: "pane-m1", content: { terminal: "tm1" } },
    };

    let setOffline: ((next: boolean) => void) | undefined;

    function MachineHarness() {
      const [offline, updateOffline] = useState(false);
      setOffline = updateOffline;
      useEnvironmentTopology(client, false, true);
      const machine = offline
        ? {
            id: "m-1",
            name: "devbox",
            state: "unreachable",
            since: baseNow - 60_000,
            why: "connection refused",
            host: "devbox.local",
            version: null,
          }
        : {
            id: "m-1",
            name: "devbox",
            state: "connected",
            since: baseNow - 60_000,
            why: null,
            host: "devbox.local",
            version: null,
          };
      return (
        <WorkbenchTabPanel
          environmentId="env-local"
          coreId="core-m1"
          spaceId="space-m1"
          tab={tab}
          stage={stage}
          layoutVersion={1}
          visible
          live={false}
          focused="pane-m1"
          expanded={undefined}
          canZoom={false}
          adjustable={false}
          splitPreview={undefined}
          disabled={false}
          repository={undefined}
          recoveries={0}
          machine={machine}
          machineRecoveries={0}
          actions={actions}
        />
      );
    }

    const queryClient = createTestQueryClient();
    const rootRoute = createRootRoute({
      component: () => (
        <QueryClientProvider client={queryClient}>
          <WorkbenchContext value={workbench}>
            <MachineHarness />
          </WorkbenchContext>
        </QueryClientProvider>
      ),
    });
    const router = createRouter({
      routeTree: rootRoute,
      history: createMemoryHistory({ initialEntries: ["/"] }),
    });
    await act(async () => {
      await router.load();
    });
    const stores = createWorkbenchStores();
    render(
      <WorkbenchStoresProvider stores={stores}>
        <RouterProvider router={router} />
      </WorkbenchStoresProvider>,
    );

    await act(async () => {
      await vi.waitFor(() => expect(pushStream).toBeDefined());
    });
    await act(async () => {
      pushStream?.({
        kind: "snapshot",
        revision: 1,
        generation: 1,
        reason: "initial",
        localCore: {
          state: "connected",
          generation: 1,
          freshness: "fresh",
          lastSyncedAt: baseNow,
        },
        machines: [],
        directory: {
          environmentId: "env-local",
          name: "Local Mac",
          freshness: "fresh",
          coreStatus: {
            state: "connected",
            generation: 1,
            freshness: "fresh",
            lastSyncedAt: baseNow,
          },
          cores: [
            {
              coreId: "core-m1",
              name: "devbox",
              freshness: "fresh",
              terminals: [{ address: "tm1", name: null, title: "remote-shell", state: "live" }],
            },
          ],
        },
      });
      await vi.advanceTimersByTimeAsync(0);
    });

    // Online live pane registers no clock timer at all.
    expect(
      document.querySelector('[data-layout-pane="pane-m1"] [data-slot="pane-title"]'),
    ).toHaveTextContent("remote-shell");
    expect(setIntervalSpy.mock.calls.filter(([, ms]) => ms === 1_000)).toHaveLength(0);
    expect(setTimeoutSpy.mock.calls.filter(([, ms]) => minuteAlignedDelay(ms))).toHaveLength(0);

    // Machine target goes offline (1 min elapsed): status bar renders immediately and arms 1 minute-aligned wake, never a one-second interval.
    act(() => {
      setOffline?.(true);
    });
    expect(setIntervalSpy.mock.calls.filter(([, ms]) => ms === 1_000)).toHaveLength(0);
    expect(setTimeoutSpy.mock.calls.filter(([, ms]) => minuteAlignedDelay(ms))).toHaveLength(1);
    const lostBar = document.querySelector('[data-slot="pane-lost-bar"]');
    expect(lostBar).toHaveTextContent("1 min");

    // The 10_020_000 wake still reads 1 min (80s offline); the 10_080_000 wake refreshes to 2 min.
    act(() => {
      vi.advanceTimersByTime(19_899);
    });
    expect(document.querySelector('[data-slot="pane-lost-bar"]')).toHaveTextContent("1 min");
    act(() => {
      vi.advanceTimersByTime(60_001);
    });
    expect(document.querySelector('[data-slot="pane-lost-bar"]')).toHaveTextContent("2 min");

    stage.dispose();
    vi.useRealTimers();
  });
});

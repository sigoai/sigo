import { createDaemonRpcSession } from "@sigo/daemon-protocol";
import type { EnvironmentStreamEvent } from "@sigo/environment/contract";
import { createTestQueryClient } from "@sigo/state/testing";
import { QueryClientProvider } from "@tanstack/react-query";
import { act, render, screen, waitFor } from "@testing-library/react";
import ky from "ky";
import { Profiler } from "react";
import { afterEach, describe, expect, test } from "vitest";

import { type WebChannelAttachment } from "./channel-worker-bridge.ts";
import type { EnvironmentClient } from "./environment-api.ts";
import {
  probeEnvironmentProjection,
  resetEnvironmentProjectionStores,
  useEnvironmentProjection,
  useEnvironmentTopology,
} from "./environment-projection.ts";
import {
  readEnvironmentTerminal,
  resolveProjectedTerminal,
  useEnvironmentTabLabels,
  useEnvironmentTerminal,
} from "./environment-terminal-store.ts";
import { environmentFeed } from "./testing/environment-feed.ts";

/** Client for fixtures whose subject never issues a typed RPC. */
const noRpc = createDaemonRpcSession({
  open() {
    throw new Error("Unexpected RPC.");
  },
  isGateError: () => false,
}).rpc;

function makeSnapshotEvent(
  revision: number,
  generation: number,
  terminals: {
    address: string;
    name?: string | null;
    title?: string;
    state: "live" | "finished";
  }[],
): EnvironmentStreamEvent {
  return {
    kind: "snapshot",
    revision,
    generation,
    reason: "initial",
    localCore: {
      state: "connected",
      generation,
      freshness: "fresh",
      lastSyncedAt: 1_000,
    },
    machines: [],
    directory: {
      environmentId: "env-web-1",
      name: "Mac",
      freshness: "fresh",
      coreStatus: {
        state: "connected",
        generation,
        freshness: "fresh",
        lastSyncedAt: 1_000,
      },
      cores: [
        {
          coreId: "core-1",
          name: "默认 core",
          freshness: "fresh",
          terminals: terminals.map((t) => ({
            address: t.address,
            name: t.name ?? null,
            title: t.title ?? "",
            state: t.state,
          })),
        },
      ],
    },
  };
}
function Probe({ client, host = true }: { client: EnvironmentClient; host?: boolean }) {
  const state = useEnvironmentProjection(client, host, true);
  const terminals = state.projection?.directory.cores[0]?.terminals ?? [];
  return (
    <div>
      <span data-testid="status">{state.status}</span>
      <span data-testid="transport">{state.transportScope}</span>
      <span data-testid="core-unavailable">{String(state.coreUnavailable)}</span>
      <span data-testid="refusal">{state.refusal ?? "none"}</span>
      <span data-testid="freshness">{state.projection?.localCore.freshness ?? "none"}</span>
      <span data-testid="recoveries">{state.recoveries}</span>
      <span data-testid="terminals">
        {terminals.map((t) => `${t.address}:${t.title}`).join(",")}
      </span>
    </div>
  );
}
async function noChannel(): Promise<WebChannelAttachment> {
  throw new Error("Unexpected channel request.");
}

async function idle(ms: number) {
  await act(async () => {
    await new Promise((resolve) => setTimeout(resolve, ms));
  });
}
afterEach(() => {
  resetEnvironmentProjectionStores();
});
describe("Web/Desktop EnvironmentProjectionStore", () => {
  test("断联后建连进行中时，probeEnvironmentProjection 不打断在途建连请求", async () => {
    let secondDialAborted = false;
    let resolveSecondDial: (() => void) | undefined;
    const { topic, streams, targets } = environmentFeed(async (signal) => {
      if (targets.length === 1) throw new Error("The Environment channel closed.");
      await new Promise<void>((resolve, reject) => {
        resolveSecondDial = resolve;
        signal.addEventListener(
          "abort",
          () => {
            secondDialAborted = true;
            reject(signal.reason);
          },
          { once: true },
        );
      });
    });
    const client: EnvironmentClient = {
      target: {
        via: "local",
        environmentId: "env-probe-inflight",
      },
      api: ky,
      topic,
      rpc: noRpc,
      connection: undefined,
      channel: noChannel,
    };
    render(
      <QueryClientProvider client={createTestQueryClient()}>
        <Probe client={client} host={true} />
      </QueryClientProvider>,
    );

    // Wait for the 1st failure to enter backoff, then wake immediately to start the 2nd in-flight dial.
    await waitFor(() =>
      expect(screen.getByTestId("transport")).toHaveTextContent("host_daemon_unavailable"),
    );
    expect(targets).toHaveLength(1);
    act(() => probeEnvironmentProjection(client));
    await waitFor(() => expect(resolveSecondDial).toBeDefined());
    expect(targets).toHaveLength(2);

    // Probe again while the 2nd dial is in-flight: must not abort this dial.
    act(() => probeEnvironmentProjection(client));
    await idle(30);
    expect(secondDialAborted).toBe(false);
    expect(targets).toHaveLength(2);
    act(() => resolveSecondDial?.());
    await waitFor(() => expect(streams).toHaveLength(1));
    streams[0]!.push(makeSnapshotEvent(1, 1, [{ address: "t1", title: "ok", state: "live" }]));
    await waitFor(() => expect(screen.getByTestId("status")).toHaveTextContent("ready"));
    expect(screen.getByTestId("transport")).toHaveTextContent("connected");
  });
  test("isolates single-terminal updates from topology and sibling terminal subscribers while reading initial state synchronously on frame 0", async () => {
    const { topic, streams } = environmentFeed();
    const client: EnvironmentClient = {
      target: {
        via: "local",
        environmentId: "env-fine-grained",
      },
      api: ky,
      topic,
      rpc: noRpc,
      connection: undefined,
      channel: noChannel,
    };
    const commits = {
      topology: 0,
      t1: 0,
      t2: 0,
      labels: 0,
    };
    const firstFrameSeen: string[] = [];
    function TopologyProbe() {
      const state = useEnvironmentTopology(client, true, true);
      const addresses =
        state.projection?.directory.cores[0]?.terminals.map((item) => item.address).join(",") ?? "";
      return (
        <span data-testid="topology">
          {state.status}:{state.projection?.localCore.freshness ?? "none"}:{addresses}
        </span>
      );
    }
    function TerminalProbe({
      address,
      recordFirstFrame = false,
    }: {
      address: string;
      recordFirstFrame?: boolean;
    }) {
      const terminal = useEnvironmentTerminal(client, "core-1", address);
      if (recordFirstFrame && firstFrameSeen.length === 0) {
        firstFrameSeen.push(terminal ? `${terminal.state}:${terminal.title}` : "missing");
      }
      return (
        <span data-testid={`term-${address}`}>
          {terminal ? `${terminal.state}:${terminal.title}:${terminal.cwd ?? ""}` : "missing"}
        </span>
      );
    }
    const tabs = [
      {
        id: "tab-named",
        name: "Main",
        panes: ["t1"],
      },
      {
        id: "tab-agent",
        name: "",
        panes: ["t2"],
      },
    ] as const;
    const seenLabelSnapshots: (readonly string[])[] = [];
    function TabLabelsProbe() {
      const labels = useEnvironmentTabLabels(client, "core-1", tabs, undefined);
      seenLabelSnapshots.push(labels);
      return <span data-testid="tab-labels">{labels.join("|")}</span>;
    }
    function Harness({ mountLatePane }: { mountLatePane: boolean }) {
      return (
        <QueryClientProvider client={createTestQueryClient()}>
          <Profiler
            id="topology"
            onRender={() => {
              commits.topology += 1;
            }}
          >
            <TopologyProbe />
          </Profiler>
          <Profiler
            id="t1"
            onRender={() => {
              commits.t1 += 1;
            }}
          >
            <TerminalProbe address="t1" />
          </Profiler>
          <Profiler
            id="t2"
            onRender={() => {
              commits.t2 += 1;
            }}
          >
            <TerminalProbe address="t2" />
          </Profiler>
          <Profiler
            id="labels"
            onRender={() => {
              commits.labels += 1;
            }}
          >
            <TabLabelsProbe />
          </Profiler>
          {mountLatePane && <TerminalProbe address="t2" recordFirstFrame />}
        </QueryClientProvider>
      );
    }
    const { rerender } = render(<Harness mountLatePane={false} />);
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
        environmentId: "env-fine-grained",
        name: "Mac",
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
              {
                address: "t1",
                name: null,
                title: "zsh",
                state: "live",
                cwd: "/repo/a",
              },
              {
                address: "t2",
                name: null,
                title: "Initial task",
                state: "finished",
                exitCode: 0,
                finishedAt: 900,
                program: {
                  key: "claude",
                  name: "Claude Code",
                  agent: true,
                },
              },
            ],
          },
        ],
      },
    });
    await waitFor(() =>
      expect(screen.getByTestId("topology")).toHaveTextContent("ready:fresh:t1,t2"),
    );
    expect(screen.getByTestId("term-t1")).toHaveTextContent("live:zsh:/repo/a");
    expect(screen.getByTestId("term-t2")).toHaveTextContent("finished:Initial task:");
    expect(screen.getByTestId("tab-labels")).toHaveTextContent("Main|Initial task");
    expect(readEnvironmentTerminal(client, "core-1", "t2")?.state).toBe("finished");

    // Mount a brand-new pane subscriber after snapshot is already in store: frame 0 must read the terminal synchronously with zero empty-state flash.
    const labelsBeforeRerender = seenLabelSnapshots.at(-1);
    rerender(<Harness mountLatePane />);
    expect(firstFrameSeen).toEqual(["finished:Initial task"]);
    expect(seenLabelSnapshots.at(-1)).toBe(labelsBeforeRerender);
    expect(
      resolveProjectedTerminal(client, readEnvironmentTerminal(client, "core-1", "t2"), [], "t2")
        ?.title,
    ).toBe("Initial task");
    expect(
      resolveProjectedTerminal(
        {
          ...client,
          target: {
            via: "local",
            environmentId: "env-cold",
          },
        },
        undefined,
        [
          {
            address: "cold-1",
            name: null,
            title: "fallback",
            state: "live",
          },
        ],
        "cold-1",
      )?.title,
    ).toBe("fallback");
    const baseline = {
      ...commits,
    };

    // 1. Duplicate field values on terminal_upsert: structural sharing drops no-op notifications completely.
    streams[0]!.push({
      kind: "delta",
      revision: 2,
      generation: 1,
      coreId: "core-1",
      freshness: "fresh",
      upserts: [
        {
          address: "t1",
          name: null,
          title: "zsh",
          state: "live",
          cwd: "/repo/a",
        },
      ],
    });
    await idle(40);
    expect(commits).toEqual(baseline);

    // 2. Single-terminal title + cwd update on t1 (inside an explicitly named tab): only t1 re-renders; topology, t2, and tab labels stay untouched.
    streams[0]!.push({
      kind: "delta",
      revision: 3,
      generation: 1,
      coreId: "core-1",
      freshness: "fresh",
      upserts: [
        {
          address: "t1",
          name: null,
          title: "vim",
          state: "live",
          cwd: "/repo/b",
        },
      ],
    });
    await waitFor(() =>
      expect(screen.getByTestId("term-t1")).toHaveTextContent("live:vim:/repo/b"),
    );
    expect(commits.topology).toBe(baseline.topology);
    expect(commits.t2).toBe(baseline.t2);
    expect(commits.labels).toBe(baseline.labels);
    expect(commits.t1).toBe(baseline.t1 + 1);

    // 3. Agent lead terminal t2 changes title on an unnamed tab: t2 and tab labels update, while topology and t1 still do not re-render.
    const afterT1 = {
      ...commits,
    };
    streams[0]!.push({
      kind: "delta",
      revision: 4,
      generation: 1,
      coreId: "core-1",
      freshness: "fresh",
      upserts: [
        {
          address: "t2",
          name: null,
          title: "Updated agent task",
          state: "finished",
          exitCode: 0,
          finishedAt: 900,
          program: {
            key: "claude",
            name: "Claude Code",
            agent: true,
          },
        },
      ],
    });
    await waitFor(() =>
      expect(screen.getByTestId("tab-labels")).toHaveTextContent("Main|Updated agent task"),
    );
    expect(commits.topology).toBe(afterT1.topology);
    expect(commits.t1).toBe(afterT1.t1);
    expect(commits.t2).toBe(afterT1.t2 + 1);

    // 4. Adding a new terminal address t3 IS a topology change: topology updates while t1 and t2 stay untouched.
    const afterT2 = {
      ...commits,
    };
    streams[0]!.push({
      kind: "delta",
      revision: 5,
      generation: 1,
      coreId: "core-1",
      freshness: "fresh",
      upserts: [
        {
          address: "t3",
          name: null,
          title: "bash",
          state: "live",
        },
      ],
    });
    await waitFor(() =>
      expect(screen.getByTestId("topology")).toHaveTextContent("ready:fresh:t1,t2,t3"),
    );
    expect(commits.t1).toBe(afterT2.t1);
    expect(commits.t2).toBe(afterT2.t2);
  });
  test("propagates scratch metadata transitions through structural sharing when sigo.scratch is added or cleared", async () => {
    const { topic, streams } = environmentFeed();
    const client: EnvironmentClient = {
      target: {
        via: "local",
        environmentId: "env-scratch-share",
      },
      api: ky,
      topic,
      rpc: noRpc,
      connection: undefined,
      channel: noChannel,
    };
    function ScratchProbe() {
      useEnvironmentTopology(client, true, true);
      const terminal = useEnvironmentTerminal(client, "core-1", "t1");
      const label = terminal?.scratch
        ? terminal.scratch.foregroundBusy
          ? `${terminal.scratch.root}:busy`
          : terminal.scratch.root
        : "none";
      return <div data-testid="scratch-root">{label}</div>;
    }
    const queryClient = createTestQueryClient();
    render(
      <QueryClientProvider client={queryClient}>
        <ScratchProbe />
      </QueryClientProvider>,
    );
    await waitFor(() => expect(streams).toHaveLength(1));
    streams[0]!.push(
      makeSnapshotEvent(1, 1, [
        {
          address: "t1",
          name: null,
          title: "zsh",
          state: "live",
        },
      ]),
    );
    await waitFor(() => expect(screen.getByTestId("scratch-root")).toHaveTextContent("none"));
    streams[0]!.push({
      kind: "delta",
      revision: 2,
      generation: 1,
      coreId: "core-1",
      freshness: "fresh",
      upserts: [
        {
          address: "t1",
          name: null,
          title: "zsh",
          state: "live",
          scratch: {
            root: "/repo/worktree",
          },
        },
      ],
    });
    await waitFor(() =>
      expect(screen.getByTestId("scratch-root")).toHaveTextContent("/repo/worktree"),
    );
    streams[0]!.push({
      kind: "delta",
      revision: 3,
      generation: 1,
      coreId: "core-1",
      freshness: "fresh",
      upserts: [
        {
          address: "t1",
          name: null,
          title: "zsh",
          state: "live",
          scratch: {
            root: "/repo/worktree",
            foregroundBusy: true,
          },
        },
      ],
    });
    await waitFor(() =>
      expect(screen.getByTestId("scratch-root")).toHaveTextContent("/repo/worktree:busy"),
    );
    streams[0]!.push({
      kind: "delta",
      revision: 4,
      generation: 1,
      coreId: "core-1",
      freshness: "fresh",
      upserts: [
        {
          address: "t1",
          name: null,
          title: "zsh",
          state: "live",
        },
      ],
    });
    await waitFor(() => expect(screen.getByTestId("scratch-root")).toHaveTextContent("none"));
  });
});

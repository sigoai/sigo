import { createDaemonRpcSession } from "@sigo/daemon-protocol";
import type { EnvironmentStreamEvent } from "@sigo/environment/contract";
import type { ChannelState } from "@sigo/relay/channel-client";
import { createTestQueryClient } from "@sigo/state/testing";
import { QueryClientProvider } from "@tanstack/react-query";
import { act, render, screen, waitFor } from "@testing-library/react";
import { afterEach, describe, expect, test, vi } from "vitest";

import { deferred } from "../../testing/deferred.ts";
import * as storage from "../security/offline-snapshot.ts";
import { ENVIRONMENT_TOPIC } from "./channel-port.ts";
import { WebApprovalPending, type WebChannelAttachment } from "./channel-worker-bridge.ts";
import type { EnvironmentClient } from "./environment-api.ts";
import {
  clearEnvironmentSignedOut,
  markEnvironmentSignedOut,
  probeEnvironmentProjection,
  reconnectEnvironmentProjection,
  resetEnvironmentProjectionStores,
  useEnvironmentProjection,
} from "./environment-projection.ts";
import { webProjectionTransport } from "./projection-transport.ts";
import { RemoteAccessRefused } from "./remote-refusal.ts";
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
            terminalId: t.address,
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
        {terminals.map((t) => `${t.terminalId}:${t.title}`).join(",")}
      </span>
    </div>
  );
}
async function noChannel(): Promise<WebChannelAttachment> {
  throw new Error("Unexpected channel request.");
}
function makeRelayClient(
  topic: EnvironmentClient["topic"],
  id = "env-relay-1",
  approvalStatus?: WebChannelAttachment["approvalStatus"],
): EnvironmentClient {
  const service = new URL("https://relay.example.test");
  const environment = {
    id,
    name: "Lab Mac",
    publicKey: "pin-1",
    linkedAt: new Date(1_000),
    online: true,
    latencyMs: 12,
    lastSeenAt: new Date(1_000),
  };
  const account = {
    relay: async () => service,
    environments: async () => [environment],
    token: async () => "jwt-token",
    grant: async () => "grant-token",
    label: () =>
      ({
        name: "Chrome",
        kind: "browser",
      }) as const,
  };
  return {
    target: {
      via: "relay",
      service,
      environmentId: id,
      account,
    },
    topic,
    rpc: noRpc,
    connectedRpc: noRpc,
    connection: {
      relay: account.relay,
      environment: async () => environment,
      refreshEnvironment: async () => environment,
      credential: account.token,
      grant: account.grant,
      label: account.label,
    },
    channel: approvalStatus
      ? async () => ({
          openTerminalRecords() {
            throw new Error("Unexpected stream.");
          },
          topic() {
            throw new Error("Unexpected topic subscription.");
          },
          followInbox: () => () => {},
          followStatus: () => () => {},
          approvalStatus,
          cancelApproval: async () => {},
          protoSession() {
            throw new Error("Unexpected session.");
          },
          probe() {},
          detach() {},
          retire() {},
        })
      : noChannel,
  };
}
async function idle(ms: number) {
  await act(async () => {
    await new Promise((resolve) => setTimeout(resolve, ms));
  });
}
afterEach(() => {
  resetEnvironmentProjectionStores();
  vi.restoreAllMocks();
});
describe("Web/Desktop EnvironmentProjectionStore", () => {
  test("a restarted subscription can use a pending snapshot read after the first one ends", async () => {
    const pending = deferred<{ value: unknown; savedAt: number }>();
    const read = vi.fn(() => pending.promise);
    vi.spyOn(storage, "webOfflineSnapshot").mockReturnValue({ read, save: vi.fn() });
    const { topic } = environmentFeed();
    const client = makeRelayClient(topic);
    const transport = webProjectionTransport("relay", () => client);
    const first = new AbortController();
    const previous = transport.loadSnapshot!(first.signal);
    first.abort();
    const next = transport.loadSnapshot!(new AbortController().signal);
    const cached = { value: makeSnapshotEvent(1, 1, []), savedAt: Date.now() };
    pending.resolve(cached);
    await expect(previous).resolves.toBeUndefined();
    await expect(next).resolves.toMatchObject({ event: cached.value, savedAt: cached.savedAt });
    expect(read).toHaveBeenCalledTimes(1);
  });

  test("消费首帧快照、增量与状态，断线自动重连并收敛到新快照，不轮询终端目录", async () => {
    const { topic, streams, targets } = environmentFeed();
    const client: EnvironmentClient = {
      target: {
        via: "local",
        environmentId: "env-web-1",
      },
      topic,
      rpc: noRpc,
      connectedRpc: noRpc,
      connection: undefined,
      channel: noChannel,
    };
    const queryClient = createTestQueryClient();
    render(
      <QueryClientProvider client={queryClient}>
        <Probe client={client} />
      </QueryClientProvider>,
    );

    // Wait for the initial stream to open and push the first snapshot frame.
    await waitFor(() => expect(streams).toHaveLength(1));
    streams[0]!.push(
      makeSnapshotEvent(1, 1, [
        {
          address: "t1",
          title: "v1",
          state: "live",
        },
      ]),
    );
    await waitFor(() => expect(screen.getByTestId("status")).toHaveTextContent("ready"));
    expect(screen.getByTestId("terminals")).toHaveTextContent("t1:v1");

    // Push an in-order delta and syncing status.
    {
      streams[0]!.push({
        kind: "delta",
        revision: 2,
        generation: 1,
        coreId: "core-1",
        upserts: [
          {
            terminalId: "t1",
            name: null,
            title: "v2",
            state: "live",
          },
        ],
      });
      streams[0]!.push({
        kind: "status",
        revision: 3,
        generation: 1,
        freshness: "syncing",
        localCore: {
          state: "connected",
          generation: 1,
          freshness: "syncing",
          lastSyncedAt: 1_000,
        },
      });
    }
    await waitFor(() => {
      expect(screen.getByTestId("terminals")).toHaveTextContent("t1:v2");
      expect(screen.getByTestId("freshness")).toHaveTextContent("syncing");
    });

    // Losing the subscription reconnects at once and converges on the new snapshot.
    streams[0]!.close();
    await waitFor(() => expect(streams).toHaveLength(2));
    streams[1]!.push(
      makeSnapshotEvent(10, 1, [
        {
          address: "t1",
          title: "resynced",
          state: "live",
        },
        {
          address: "t2",
          title: "new",
          state: "live",
        },
      ]),
    );
    await waitFor(() =>
      expect(screen.getByTestId("terminals")).toHaveTextContent("t1:resynced,t2:new"),
    );
    expect(screen.getByTestId("freshness")).toHaveTextContent("fresh");
    // Only Environment subscriptions throughout; the client has no RPC for polling the directory.
    expect(targets).toEqual([{ method: ENVIRONMENT_TOPIC }, { method: ENVIRONMENT_TOPIC }]);
  });
  test("the local browser distinguishes Host daemon transport loss from an unavailable core", async () => {
    let mode: "core_unavailable" | "network_down" | "stream" = "core_unavailable";
    const { topic, streams } = environmentFeed(() => {
      if (mode === "core_unavailable") return "unavailable";
      if (mode === "network_down") throw new Error("The Environment channel closed.");
    });
    const client: EnvironmentClient = {
      target: {
        via: "local",
        environmentId: "env-browser-local",
      },
      topic,
      rpc: noRpc,
      connectedRpc: noRpc,
      connection: undefined,
      channel: noChannel,
    };
    render(
      <QueryClientProvider client={createTestQueryClient()}>
        <Probe client={client} host={false} />
      </QueryClientProvider>,
    );
    await waitFor(() => expect(screen.getByTestId("core-unavailable")).toHaveTextContent("true"));
    expect(screen.getByTestId("transport")).toHaveTextContent("connected");

    // Switch to Host daemon unreachable: transport scope becomes host_daemon_unavailable and coreUnavailable resets to false.
    // Wake backoff via immediate probe instead of waiting on the backoff timer (this verifies distinguishing the two failure modes, not backoff timing).
    mode = "network_down";
    act(() => probeEnvironmentProjection(client));
    await waitFor(() =>
      expect(screen.getByTestId("transport")).toHaveTextContent("host_daemon_unavailable"),
    );
    expect(screen.getByTestId("core-unavailable")).toHaveTextContent("false");

    // Restore connectivity and push the initial snapshot.
    mode = "stream";
    act(() => probeEnvironmentProjection(client));
    await waitFor(() => expect(streams.length).toBeGreaterThanOrEqual(1));
    streams[0]!.push(
      makeSnapshotEvent(1, 1, [
        {
          address: "t1",
          title: "ok",
          state: "live",
        },
      ]),
    );
    await waitFor(() => expect(screen.getByTestId("status")).toHaveTextContent("ready"));
    expect(screen.getByTestId("transport")).toHaveTextContent("connected");
    expect(screen.getByTestId("terminals")).toHaveTextContent("t1:ok");
  });
  test("a revoked channel clears the current projection and stops reconnecting", async () => {
    let revoked = false;
    const { topic, streams, targets } = environmentFeed(() => {
      if (revoked) throw new RemoteAccessRefused("device_revoked");
    });
    const client = makeRelayClient(topic, "env-relay-revoke");
    render(
      <QueryClientProvider client={createTestQueryClient()}>
        <Probe client={client} host={false} />
      </QueryClientProvider>,
    );
    await waitFor(() => expect(streams).toHaveLength(1));
    streams[0]!.push(
      makeSnapshotEvent(1, 1, [
        {
          address: "t7",
          title: "relay-ok",
          state: "live",
        },
      ]),
    );
    await waitFor(() => expect(screen.getByTestId("status")).toHaveTextContent("ready"));
    expect(screen.getByTestId("transport")).toHaveTextContent("connected");
    expect(screen.getByTestId("terminals")).toHaveTextContent("t7:relay-ok");

    // Simulate server revoking the device and closing the stream: client detects immediately, clears protected directory, and stops silent retries.
    revoked = true;
    streams[0]!.close();
    await waitFor(() => expect(screen.getByTestId("status")).toHaveTextContent("refused"));
    expect(screen.getByTestId("refusal")).toHaveTextContent("device_revoked");
    expect(screen.getByTestId("transport")).toHaveTextContent("unauthorized");
    expect(screen.getByTestId("terminals")).toHaveTextContent("");

    // Wait past the backoff interval to verify silent retries have stopped.
    const requestsAfterRevoke = targets.length;
    await idle(700);
    expect(targets.length).toBe(requestsAfterRevoke);
  });
  test("经中继 Web：显式退出电脑后立即断开并停止重连", async () => {
    const { topic, streams, targets } = environmentFeed();
    const client = makeRelayClient(topic, "env-relay-signout");
    render(
      <QueryClientProvider client={createTestQueryClient()}>
        <Probe client={client} host={false} />
      </QueryClientProvider>,
    );
    await waitFor(() => expect(streams).toHaveLength(1));
    streams[0]!.push(
      makeSnapshotEvent(1, 1, [
        {
          address: "t1",
          title: "live",
          state: "live",
        },
      ]),
    );
    await waitFor(() => expect(screen.getByTestId("status")).toHaveTextContent("ready"));
    act(() => markEnvironmentSignedOut(client));
    await waitFor(() => expect(screen.getByTestId("status")).toHaveTextContent("disconnected"));
    expect(screen.getByTestId("transport")).toHaveTextContent("unauthorized");
    expect(screen.getByTestId("terminals")).toHaveTextContent("");
    const countAfterSignOut = targets.length;
    await idle(650);
    expect(targets.length).toBe(countAfterSignOut);

    // Clear signed-out flag after re-authorization and force reconnect: resumes projection stream immediately and receives new snapshot.
    await act(async () => {
      clearEnvironmentSignedOut(client);
      await reconnectEnvironmentProjection(client, {
        force: true,
      });
    });
    await waitFor(() => expect(streams).toHaveLength(2));
    expect(targets.length).toBe(countAfterSignOut + 1);
    streams[1]!.push(
      makeSnapshotEvent(2, 1, [
        {
          address: "t1",
          title: "reconnected",
          state: "live",
        },
      ]),
    );
    await waitFor(() => expect(screen.getByTestId("status")).toHaveTextContent("ready"));
    expect(screen.getByTestId("transport")).toHaveTextContent("connected");
    expect(screen.getByTestId("terminals")).toHaveTextContent("t1:reconnected");
  });
  test("pending approval reports a distinct state and uses the channel denial", async () => {
    const review = {
      code: "123-456",
      expiresAt: Date.now() + 60_000,
    };
    const state: ChannelState = {
      status: "pending-approval",
    };
    const client = makeRelayClient(
      environmentFeed(() => {
        throw new WebApprovalPending(review);
      }).topic,
      "env-relay-denied",
      () => ({
        state,
        refusal: "approval_denied",
      }),
    );
    render(
      <QueryClientProvider client={createTestQueryClient()}>
        <Probe client={client} host={false} />
      </QueryClientProvider>,
    );
    await waitFor(() => expect(screen.getByTestId("status")).toHaveTextContent("approval"));
    await waitFor(
      () => {
        expect(screen.getByTestId("status")).toHaveTextContent("refused");
        expect(screen.getByTestId("refusal")).toHaveTextContent("approval_denied");
      },
      {
        timeout: 5_000,
      },
    );
  });
});

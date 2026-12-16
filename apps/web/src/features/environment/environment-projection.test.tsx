import { createDaemonRpcSession } from "@sigo/daemon-protocol";
import { ENVIRONMENT_STREAM_PATH, type EnvironmentStreamEvent } from "@sigo/environment/contract";
import type { ChannelState } from "@sigo/relay/channel-client";
import { createTestQueryClient } from "@sigo/state/testing";
import { QueryClientProvider } from "@tanstack/react-query";
import { act, render, screen, waitFor } from "@testing-library/react";
import ky from "ky";
import { afterEach, describe, expect, test, vi } from "vitest";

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
import { RemoteAccessRefused } from "./remote-refusal.ts";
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
function makeStreamResponse(
  onStart: (push: (event: EnvironmentStreamEvent) => void, close: () => void) => void,
) {
  const encoder = new TextEncoder();
  const stream = new ReadableStream<Uint8Array>({
    start(controller) {
      onStart(
        (event) => controller.enqueue(encoder.encode(JSON.stringify(event) + "\n")),
        () => controller.close(),
      );
    },
  });
  return new Response(stream, {
    status: 200,
    headers: {
      "Content-Type": "application/x-ndjson",
    },
  });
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
async function noChannel(): Promise<WebChannelAttachment> {
  throw new Error("Unexpected channel request.");
}
function makeRelayClient(
  mockFetch: typeof fetch,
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
    api: ky.create({
      retry: 0,
      timeout: false,
      fetch: mockFetch,
    }),
    rpc: noRpc,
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
          async fetch() {
            throw new Error("Unexpected request.");
          },
          open() {
            throw new Error("Unexpected stream.");
          },
          topic() {
            throw new Error("Unexpected topic subscription.");
          },
          followInbox: () => () => {},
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
  vi.unstubAllGlobals();
});
describe("Web/Desktop EnvironmentProjectionStore", () => {
  test("消费首帧快照、增量与状态，遇跳号自动重连并收敛到新快照，不轮询 /api/terminals", async () => {
    const requestedPaths: string[] = [];
    const streams: {
      push: (event: EnvironmentStreamEvent) => void;
      close: () => void;
    }[] = [];
    const mockFetch: typeof fetch = async (input) => {
      const url = typeof input === "string" ? input : input instanceof URL ? input.href : input.url;
      const pathname = new URL(url, "http://localhost").pathname;
      requestedPaths.push(pathname);
      if (pathname !== ENVIRONMENT_STREAM_PATH) {
        return new Response(
          JSON.stringify({
            error: "unexpected",
          }),
          {
            status: 500,
          },
        );
      }
      return makeStreamResponse((push, close) => {
        streams.push({
          push,
          close,
        });
      });
    };
    const NodeRequest = Request;
    vi.stubGlobal(
      "Request",
      class extends NodeRequest {
        constructor(input: RequestInfo | URL, init?: RequestInit) {
          super(typeof input === "string" ? new URL(input, window.location.href) : input, init);
        }
      },
    );
    const client: EnvironmentClient = {
      target: {
        via: "local",
        environmentId: "env-web-1",
      },
      api: ky.create({
        retry: 0,
        timeout: false,
        fetch: mockFetch,
      }),
      rpc: noRpc,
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
            address: "t1",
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

    // Push a gapped delta (revision 9 != 3 + 1): triggers immediate client reconnect and converges on the new snapshot.
    streams[0]!.push({
      kind: "delta",
      revision: 9,
      generation: 1,
      coreId: "core-1",
      upserts: [
        {
          address: "t9",
          name: null,
          title: "skipped",
          state: "live",
        },
      ],
    });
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
    // Zero /api/terminals polling requests throughout.
    expect(requestedPaths.every((p) => p === ENVIRONMENT_STREAM_PATH)).toBe(true);
  });
  test("the local browser distinguishes Host daemon transport loss from a 503 core_unavailable", async () => {
    stubRelativeRequest();
    let mode: "core_unavailable" | "network_down" | "stream" = "core_unavailable";
    const streams: {
      push: (event: EnvironmentStreamEvent) => void;
      close: () => void;
    }[] = [];
    const mockFetch: typeof fetch = async (input) => {
      const url = typeof input === "string" ? input : input instanceof URL ? input.href : input.url;
      const pathname = new URL(url, "http://localhost").pathname;
      if (pathname !== ENVIRONMENT_STREAM_PATH) {
        return new Response(
          JSON.stringify({
            error: "unexpected",
          }),
          {
            status: 500,
          },
        );
      }
      if (mode === "core_unavailable") {
        return new Response(
          JSON.stringify({
            error: "core_unavailable",
          }),
          {
            status: 503,
            headers: {
              "Content-Type": "application/json",
            },
          },
        );
      }
      if (mode === "network_down") {
        throw new TypeError("Failed to fetch");
      }
      return makeStreamResponse((push, close) => {
        streams.push({
          push,
          close,
        });
      });
    };
    const client: EnvironmentClient = {
      target: {
        via: "local",
        environmentId: "env-browser-local",
      },
      api: ky.create({
        retry: 0,
        timeout: false,
        fetch: mockFetch,
      }),
      rpc: noRpc,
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
    stubRelativeRequest();
    let revoked = false;
    let streamRequests = 0;
    const requestedPaths: string[] = [];
    const streams: {
      push: (event: EnvironmentStreamEvent) => void;
      close: () => void;
    }[] = [];
    const mockFetch: typeof fetch = async (input) => {
      const url = typeof input === "string" ? input : input instanceof URL ? input.href : input.url;
      const pathname = new URL(url, "http://localhost").pathname;
      requestedPaths.push(pathname);
      if (pathname === ENVIRONMENT_STREAM_PATH) {
        streamRequests += 1;
        if (revoked) throw new RemoteAccessRefused("device_revoked");
        return makeStreamResponse((push, close) => {
          streams.push({
            push,
            close,
          });
        });
      }
      return new Response(
        JSON.stringify({
          error: "unexpected",
        }),
        {
          status: 500,
        },
      );
    };
    const client = makeRelayClient(mockFetch, "env-relay-revoke");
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
    expect(requestedPaths.includes("/api/terminals")).toBe(false);

    // Simulate server revoking the device and closing the stream: client detects immediately, clears protected directory, and stops silent retries.
    revoked = true;
    streams[0]!.close();
    await waitFor(() => expect(screen.getByTestId("status")).toHaveTextContent("refused"));
    expect(screen.getByTestId("refusal")).toHaveTextContent("device_revoked");
    expect(screen.getByTestId("transport")).toHaveTextContent("unauthorized");
    expect(screen.getByTestId("terminals")).toHaveTextContent("");

    // Wait past the backoff interval to verify silent retries have stopped.
    const requestsAfterRevoke = streamRequests;
    await idle(700);
    expect(streamRequests).toBe(requestsAfterRevoke);
  });
  test("经中继 Web：显式退出电脑后立即断开并停止重连", async () => {
    stubRelativeRequest();
    let streamRequests = 0;
    const streams: {
      push: (event: EnvironmentStreamEvent) => void;
      close: () => void;
    }[] = [];
    const mockFetch: typeof fetch = async (input) => {
      const url = typeof input === "string" ? input : input instanceof URL ? input.href : input.url;
      const pathname = new URL(url, "http://localhost").pathname;
      if (pathname === ENVIRONMENT_STREAM_PATH) {
        streamRequests += 1;
        return makeStreamResponse((push, close) => {
          streams.push({
            push,
            close,
          });
        });
      }
      return new Response(
        JSON.stringify({
          error: "unexpected",
        }),
        {
          status: 500,
        },
      );
    };
    const client = makeRelayClient(mockFetch, "env-relay-signout");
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
    const countAfterSignOut = streamRequests;
    await idle(650);
    expect(streamRequests).toBe(countAfterSignOut);

    // Clear signed-out flag after re-authorization and force reconnect: resumes projection stream immediately and receives new snapshot.
    await act(async () => {
      clearEnvironmentSignedOut(client);
      await reconnectEnvironmentProjection(client, {
        force: true,
      });
    });
    await waitFor(() => expect(streams).toHaveLength(2));
    expect(streamRequests).toBe(countAfterSignOut + 1);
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
    stubRelativeRequest();
    const review = {
      code: "123-456",
      expiresAt: Date.now() + 60_000,
    };
    const state: ChannelState = {
      status: "pending-approval",
    };
    const client = makeRelayClient(
      async () => {
        throw new WebApprovalPending(review);
      },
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

import { accessSessionKeeper } from "@sigo/access/client";
import { ENVIRONMENT_STREAM_PATH, type EnvironmentStreamEvent } from "@sigo/environment/contract";
import { createTestQueryClient } from "@sigo/state/testing";
import { QueryClientProvider } from "@tanstack/react-query";
import { act, render, screen, waitFor } from "@testing-library/react";
import ky from "ky";
import { Profiler } from "react";
import { afterEach, describe, expect, test, vi } from "vitest";

import { getOrCreateDeviceKey } from "./device-key.ts";
import type { EnvironmentClient } from "./environment-api.ts";
import {
  clearEnvironmentSignedOut,
  markEnvironmentSignedOut,
  probeEnvironmentProjection,
  reconnectEnvironmentProjection,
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
import {
  clearWaitingApproval,
  joinRemoteEnvironment,
  loadWaitingApproval,
} from "./remote-access.ts";

vi.mock("./device-key.ts", async () => {
  const pair = await crypto.subtle.generateKey({ name: "ECDSA", namedCurve: "P-256" }, true, [
    "sign",
    "verify",
  ]);
  const jwk = await crypto.subtle.exportKey("jwk", pair.publicKey);
  const publicKey = { kty: "EC" as const, crv: "P-256" as const, x: jwk.x!, y: jwk.y! };
  return {
    getOrCreateDeviceKey: async () => pair,
    loadDeviceKey: async () => pair,
    devicePublicKey: async () => publicKey,
    signChallenge: async (_key: CryptoKeyPair, _purpose: string, challenge: string) => ({
      challenge,
      key: publicKey,
      signature: "A".repeat(86),
    }),
  };
});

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
    headers: { "Content-Type": "application/x-ndjson" },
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

function makeRelayClient(mockFetch: typeof fetch, id = "env-relay-1"): EnvironmentClient {
  // The mock fetch ignores the session, so every lease shares the one API.
  const api = ky.create({ retry: 0, timeout: false, fetch: mockFetch });
  const client: EnvironmentClient = {
    target: {
      via: "relay",
      service: new URL("https://relay.example.test"),
      environmentId: id,
      account: {
        relay: async () => new URL("https://relay.example.test"),
        environments: async () => [
          {
            id,
            name: "Lab Mac",
            publicKey: "pin-1",
            linkedAt: new Date(1_000),
            online: true,
            latencyMs: 12,
            lastSeenAt: new Date(1_000),
          },
        ],
        token: async () => "jwt-token",
        grant: async () => "grant-token",
        label: () => ({ name: "Chrome", kind: "browser" }),
      },
    },
    api,
    connection: {
      relay: async () => new URL("https://relay.example.test"),
      environment: async () => ({ name: "Lab Mac", publicKey: "pin-1" }),
      pin: async () => "pin-1",
      credential: async () => "jwt-token",
      grant: async () => "grant-token",
      label: () => ({ name: "Chrome", kind: "browser" }),
    },
    session: {
      keeper: accessSessionKeeper({
        join: async (signal) =>
          joinRemoteEnvironment(client, await getOrCreateDeviceKey(client.keyScope), signal),
      }),
      api: () => api,
    },
    keyScope: `device:https://relay.example.test:${id}`,
  };
  return client;
}

/**
 * Negative wait: pause briefly to verify nothing further happened. Delayed timers under load only weaken the check
 * without flaking; positive state waits always use condition-based `waitFor` rather than fixed durations.
 */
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
        return new Response(JSON.stringify({ error: "unexpected" }), { status: 500 });
      }
      return makeStreamResponse((push, close) => {
        streams.push({ push, close });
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
      target: { via: "local", environmentId: "env-web-1" },
      api: ky.create({ retry: 0, timeout: false, fetch: mockFetch }),
      connection: undefined,
      session: undefined,
      keyScope: "local",
    };

    const queryClient = createTestQueryClient();
    render(
      <QueryClientProvider client={queryClient}>
        <Probe client={client} />
      </QueryClientProvider>,
    );

    // Wait for the initial stream to open and push the first snapshot frame.
    await waitFor(() => expect(streams).toHaveLength(1));
    streams[0]!.push(makeSnapshotEvent(1, 1, [{ address: "t1", title: "v1", state: "live" }]));
    await waitFor(() => expect(screen.getByTestId("status")).toHaveTextContent("ready"));
    expect(screen.getByTestId("terminals")).toHaveTextContent("t1:v1");

    // Push an in-order delta and syncing status.
    {
      streams[0]!.push({
        kind: "delta",
        revision: 2,
        generation: 1,
        coreId: "core-1",
        upserts: [{ address: "t1", name: null, title: "v2", state: "live" }],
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
      upserts: [{ address: "t9", name: null, title: "skipped", state: "live" }],
    });
    await waitFor(() => expect(streams).toHaveLength(2));
    streams[1]!.push(
      makeSnapshotEvent(10, 1, [
        { address: "t1", title: "resynced", state: "live" },
        { address: "t2", title: "new", state: "live" },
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
        return new Response(JSON.stringify({ error: "unexpected" }), { status: 500 });
      }
      if (mode === "core_unavailable") {
        return new Response(JSON.stringify({ error: "core_unavailable" }), {
          status: 503,
          headers: { "Content-Type": "application/json" },
        });
      }
      if (mode === "network_down") {
        throw new TypeError("Failed to fetch");
      }
      return makeStreamResponse((push, close) => {
        streams.push({ push, close });
      });
    };

    const client: EnvironmentClient = {
      target: { via: "local", environmentId: "env-browser-local" },
      api: ky.create({ retry: 0, timeout: false, fetch: mockFetch }),
      connection: undefined,
      session: undefined,
      keyScope: "local",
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
    streams[0]!.push(makeSnapshotEvent(1, 1, [{ address: "t1", title: "ok", state: "live" }]));
    await waitFor(() => expect(screen.getByTestId("status")).toHaveTextContent("ready"));
    expect(screen.getByTestId("transport")).toHaveTextContent("connected");
    expect(screen.getByTestId("terminals")).toHaveTextContent("t1:ok");
  });

  test("经中继 Web：首次 401 自动换会话并订阅 /api/environment/stream，Access 撤销后立即终止并停止静默重试", async () => {
    stubRelativeRequest();
    let hasSession = false;
    let revoked = false;
    let streamRequests = 0;
    const requestedPaths: string[] = [];
    const streams: {
      push: (event: EnvironmentStreamEvent) => void;
      close: () => void;
    }[] = [];

    const mockFetch: typeof fetch = async (input, init) => {
      const url = typeof input === "string" ? input : input instanceof URL ? input.href : input.url;
      const pathname = new URL(url, "http://localhost").pathname;
      requestedPaths.push(pathname);
      const rawBody =
        typeof init?.body === "string"
          ? init.body
          : input instanceof Request
            ? await input.clone().text()
            : "";
      const body = rawBody ? (JSON.parse(rawBody) as { purpose?: string }) : {};

      if (pathname === "/api/challenge") {
        if (body.purpose === "directory" && (!hasSession || revoked)) {
          return new Response(JSON.stringify({ error: "session_required" }), {
            status: 401,
            headers: { "Content-Type": "application/json" },
          });
        }
        return new Response(JSON.stringify({ challenge: "C".repeat(43) }), {
          status: 200,
          headers: { "Content-Type": "application/json" },
        });
      }
      if (pathname === "/api/connect") {
        if (revoked) {
          return new Response(JSON.stringify({ error: "untrusted_device" }), {
            status: 401,
            headers: { "Content-Type": "application/json" },
          });
        }
        hasSession = true;
        return new Response(JSON.stringify({ connected: true }), {
          status: 200,
          headers: { "Content-Type": "application/json" },
        });
      }
      if (pathname === "/api/grant") {
        if (revoked) {
          return new Response(JSON.stringify({ error: "device_revoked" }), {
            status: 403,
            headers: { "Content-Type": "application/json" },
          });
        }
        hasSession = true;
        return new Response(JSON.stringify({ trusted: true }), {
          status: 200,
          headers: { "Content-Type": "application/json" },
        });
      }
      if (pathname === ENVIRONMENT_STREAM_PATH) {
        streamRequests += 1;
        if (!hasSession || revoked) {
          return new Response(JSON.stringify({ error: "session_required" }), {
            status: 401,
            headers: { "Content-Type": "application/json" },
          });
        }
        return makeStreamResponse((push, close) => {
          streams.push({ push, close });
        });
      }
      return new Response(JSON.stringify({ error: "unexpected" }), { status: 500 });
    };

    const client = makeRelayClient(mockFetch, "env-relay-revoke");
    render(
      <QueryClientProvider client={createTestQueryClient()}>
        <Probe client={client} host={false} />
      </QueryClientProvider>,
    );

    await waitFor(() => expect(streams).toHaveLength(1));
    streams[0]!.push(
      makeSnapshotEvent(1, 1, [{ address: "t7", title: "relay-ok", state: "live" }]),
    );
    await waitFor(() => expect(screen.getByTestId("status")).toHaveTextContent("ready"));
    expect(screen.getByTestId("transport")).toHaveTextContent("connected");
    expect(screen.getByTestId("terminals")).toHaveTextContent("t7:relay-ok");
    expect(requestedPaths.includes("/api/terminals")).toBe(false);

    // Simulate server revoking the device and closing the stream: client detects immediately, clears protected directory, and stops silent retries.
    revoked = true;
    hasSession = false;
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
      if (pathname === "/api/challenge") {
        return new Response(JSON.stringify({ challenge: "D".repeat(43) }), {
          status: 200,
          headers: { "Content-Type": "application/json" },
        });
      }
      if (pathname === ENVIRONMENT_STREAM_PATH) {
        streamRequests += 1;
        return makeStreamResponse((push, close) => {
          streams.push({ push, close });
        });
      }
      return new Response(JSON.stringify({ error: "unexpected" }), { status: 500 });
    };

    const client = makeRelayClient(mockFetch, "env-relay-signout");
    render(
      <QueryClientProvider client={createTestQueryClient()}>
        <Probe client={client} host={false} />
      </QueryClientProvider>,
    );

    await waitFor(() => expect(streams).toHaveLength(1));
    streams[0]!.push(makeSnapshotEvent(1, 1, [{ address: "t1", title: "live", state: "live" }]));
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
      await reconnectEnvironmentProjection(client, { force: true });
    });
    await waitFor(() => expect(streams).toHaveLength(2));
    expect(streamRequests).toBe(countAfterSignOut + 1);
    streams[1]!.push(
      makeSnapshotEvent(2, 1, [{ address: "t1", title: "reconnected", state: "live" }]),
    );
    await waitFor(() => expect(screen.getByTestId("status")).toHaveTextContent("ready"));
    expect(screen.getByTestId("transport")).toHaveTextContent("connected");
    expect(screen.getByTestId("terminals")).toHaveTextContent("t1:reconnected");
  });

  test("等待批准被拒绝后保留本标签页等待记录，刷新重连仍展示 approval_denied 而不误退回 /api/grant", async () => {
    stubRelativeRequest();
    const service = new URL("https://relay.example.test");
    const environmentId = "env-relay-denied";
    const remote = { service, environmentId };
    sessionStorage.setItem(
      `sigo-relay-approval:${service.origin}:${environmentId}`,
      JSON.stringify({ code: "123-456", expiresAt: Date.now() + 60_000 }),
    );
    const paths: string[] = [];
    const mockFetch: typeof fetch = async (input) => {
      const url = typeof input === "string" ? input : input instanceof URL ? input.href : input.url;
      const pathname = new URL(url, "http://localhost").pathname;
      paths.push(pathname);
      if (pathname === "/api/challenge") {
        return new Response(JSON.stringify({ error: "session_required" }), {
          status: 401,
          headers: { "Content-Type": "application/json" },
        });
      }
      if (pathname === "/api/approval") {
        return new Response(JSON.stringify({ state: "denied" }), {
          status: 200,
          headers: { "Content-Type": "application/json" },
        });
      }
      return new Response(JSON.stringify({ error: "unexpected" }), { status: 500 });
    };

    try {
      const client = makeRelayClient(mockFetch, environmentId);
      const { unmount } = render(
        <QueryClientProvider client={createTestQueryClient()}>
          <Probe client={client} host={false} />
        </QueryClientProvider>,
      );
      await waitFor(() => expect(screen.getByTestId("status")).toHaveTextContent("refused"));
      expect(screen.getByTestId("refusal")).toHaveTextContent("approval_denied");
      expect(loadWaitingApproval(remote)?.code).toBe("123-456");
      expect(paths).not.toContain("/api/grant");

      // Simulate full page reload: store resets while sessionStorage persists; re-subscribing still checks only /api/approval and keeps approval_denied.
      unmount();
      resetEnvironmentProjectionStores();
      render(
        <QueryClientProvider client={createTestQueryClient()}>
          <Probe client={client} host={false} />
        </QueryClientProvider>,
      );
      await waitFor(() => expect(screen.getByTestId("status")).toHaveTextContent("refused"));
      expect(screen.getByTestId("refusal")).toHaveTextContent("approval_denied");
      expect(paths).not.toContain("/api/grant");
    } finally {
      clearWaitingApproval(remote);
    }
  });

  test("断联后建连进行中时，probeEnvironmentProjection 不打断在途建连请求", async () => {
    stubRelativeRequest();
    let streamCalls = 0;
    let secondDialAborted = false;
    let resolveSecondDial: (() => void) | undefined;

    const mockFetch: typeof fetch = async (input, init) => {
      const url = typeof input === "string" ? input : input instanceof URL ? input.href : input.url;
      const pathname = new URL(url, "http://localhost").pathname;
      if (pathname === ENVIRONMENT_STREAM_PATH) {
        streamCalls += 1;
        if (streamCalls === 1) {
          throw new TypeError("Failed to fetch");
        }
        const signal = init?.signal ?? (input instanceof Request ? input.signal : undefined);
        await new Promise<void>((resolve, reject) => {
          resolveSecondDial = resolve;
          signal?.addEventListener(
            "abort",
            () => {
              secondDialAborted = true;
              reject(signal.reason ?? new Error("aborted"));
            },
            { once: true },
          );
        });
        return makeStreamResponse((push) => {
          push(makeSnapshotEvent(1, 1, [{ address: "t1", title: "ok", state: "live" }]));
        });
      }
      return new Response(JSON.stringify({ error: "unexpected" }), { status: 500 });
    };

    const client: EnvironmentClient = {
      target: { via: "local", environmentId: "env-probe-inflight" },
      api: ky.create({ retry: 0, fetch: mockFetch }),
      connection: undefined,
      session: undefined,
      keyScope: "local",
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
    expect(streamCalls).toBe(1);
    act(() => probeEnvironmentProjection(client));
    await waitFor(() => expect(resolveSecondDial).toBeDefined());
    expect(streamCalls).toBe(2);

    // Probe again while the 2nd dial is in-flight: must not abort this dial.
    act(() => probeEnvironmentProjection(client));
    await idle(30);
    expect(secondDialAborted).toBe(false);
    expect(streamCalls).toBe(2);

    act(() => resolveSecondDial?.());
    await waitFor(() => expect(screen.getByTestId("status")).toHaveTextContent("ready"));
    expect(screen.getByTestId("transport")).toHaveTextContent("connected");
  });

  test("isolates single-terminal updates from topology and sibling terminal subscribers while reading initial state synchronously on frame 0", async () => {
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

    const client: EnvironmentClient = {
      target: { via: "local", environmentId: "env-fine-grained" },
      api: ky.create({ retry: 0, timeout: false, fetch: mockFetch }),
      connection: undefined,
      session: undefined,
      keyScope: "local",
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
      { id: "tab-named", name: "Main", panes: ["t1"] },
      { id: "tab-agent", name: "", panes: ["t2"] },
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
              { address: "t1", name: null, title: "zsh", state: "live", cwd: "/repo/a" },
              {
                address: "t2",
                name: null,
                title: "Initial task",
                state: "finished",
                exitCode: 0,
                finishedAt: 900,
                program: { key: "claude", name: "Claude Code", agent: true },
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
        { ...client, target: { via: "local", environmentId: "env-cold" } },
        undefined,
        [{ address: "cold-1", name: null, title: "fallback", state: "live" }],
        "cold-1",
      )?.title,
    ).toBe("fallback");

    const baseline = { ...commits };

    // 1. Duplicate field values on terminal_upsert: structural sharing drops no-op notifications completely.
    streams[0]!.push({
      kind: "delta",
      revision: 2,
      generation: 1,
      coreId: "core-1",
      freshness: "fresh",
      upserts: [{ address: "t1", name: null, title: "zsh", state: "live", cwd: "/repo/a" }],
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
      upserts: [{ address: "t1", name: null, title: "vim", state: "live", cwd: "/repo/b" }],
    });
    await waitFor(() =>
      expect(screen.getByTestId("term-t1")).toHaveTextContent("live:vim:/repo/b"),
    );
    expect(commits.topology).toBe(baseline.topology);
    expect(commits.t2).toBe(baseline.t2);
    expect(commits.labels).toBe(baseline.labels);
    expect(commits.t1).toBe(baseline.t1 + 1);

    // 3. Agent lead terminal t2 changes title on an unnamed tab: t2 and tab labels update, while topology and t1 still do not re-render.
    const afterT1 = { ...commits };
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
          program: { key: "claude", name: "Claude Code", agent: true },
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
    const afterT2 = { ...commits };
    streams[0]!.push({
      kind: "delta",
      revision: 5,
      generation: 1,
      coreId: "core-1",
      freshness: "fresh",
      upserts: [{ address: "t3", name: null, title: "bash", state: "live" }],
    });
    await waitFor(() =>
      expect(screen.getByTestId("topology")).toHaveTextContent("ready:fresh:t1,t2,t3"),
    );
    expect(commits.t1).toBe(afterT2.t1);
    expect(commits.t2).toBe(afterT2.t2);
  });

  test("propagates scratch metadata transitions through structural sharing when sigo.scratch is added or cleared", async () => {
    stubRelativeRequest();
    const streams: { push: (event: EnvironmentStreamEvent) => void; close: () => void }[] = [];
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

    const client: EnvironmentClient = {
      target: { via: "local", environmentId: "env-scratch-share" },
      api: ky.create({ retry: 0, timeout: false, fetch: mockFetch }),
      connection: undefined,
      session: undefined,
      keyScope: "local",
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
      makeSnapshotEvent(1, 1, [{ address: "t1", name: null, title: "zsh", state: "live" }]),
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
          scratch: { root: "/repo/worktree" },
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
          scratch: { root: "/repo/worktree", foregroundBusy: true },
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
      upserts: [{ address: "t1", name: null, title: "zsh", state: "live" }],
    });
    await waitFor(() => expect(screen.getByTestId("scratch-root")).toHaveTextContent("none"));
  });
});

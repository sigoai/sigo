import {
  createDaemonRpcServer,
  DaemonRpcError,
  DirectoryFreshness,
  EnvironmentService,
  EnvironmentSnapshotReason,
  EnvironmentStreamService,
  LocalCoreConnectionState,
  StatusCode,
  UPDATE_CLIENT_DOMAIN_CODE,
  UPDATE_DAEMON_DOMAIN_CODE,
  type DaemonRpcServer,
} from "@sigo/daemon-protocol";
import {
  EnvironmentHelloRefused,
  environmentProtocolSession,
  EnvironmentUpdateRequired,
} from "@sigo/environment/client";
import { environmentHello } from "@sigo/environment/contract";
import { TopicUnavailable } from "@sigo/relay/channel-client";
import { createMemoryCarrierPair, openLocalSession, type Carrier } from "@sigo/secure-channel";
import { cleanup, render, screen } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";

import { ComputerNotices } from "../workbench/workbench-computer-notices.tsx";
import { LocalOwnerRequired } from "./channel-port.ts";
import {
  createProtoLocalProtocolExchange,
  DAEMON_PROTOCOL,
  openProtoLocalEnvironmentStream,
} from "./daemon-protocol.ts";

vi.mock("@tanstack/react-router", () => ({
  Link: ({ children }: { children?: unknown }) => children,
}));

function startLocalMuxProtoServer(setup: (server: DaemonRpcServer) => void): {
  carrier: Carrier;
  close(): Promise<void>;
} {
  const [clientCarrier, serverCarrier] = createMemoryCarrierPair();
  const ready = openLocalSession(serverCarrier, "responder").then((session) => {
    const server = createDaemonRpcServer(session);
    setup(server);
    return session;
  });
  return {
    carrier: clientCarrier,
    async close() {
      const session = await ready;
      session.close();
    },
  };
}

function renderUpdatePrompt(update: EnvironmentUpdateRequired, desktop: boolean) {
  const errorText =
    update.action === "update_client" && !desktop
      ? "Reload this page to get the latest version of Sigo."
      : update.message;
  render(
    <ComputerNotices
      environment={
        {
          isPending: false,
          isError: true,
          isFetching: false,
          dataUpdatedAt: 0,
          refetch: vi.fn(),
        } as never
      }
      local
      localCore
      result={undefined}
      update={update}
      errorText={errorText}
      isTrusted={false}
      newDevices={{ data: undefined, dataUpdatedAt: 0 } as never}
      desktop={desktop}
      client={{} as never}
      logout={{ isPending: false, mutate: vi.fn() } as never}
      authorize={{ isPending: false, mutate: vi.fn() } as never}
      approve={{ isPending: false, isError: false, mutate: vi.fn() } as never}
      deny={{ isPending: false, isError: false, mutate: vi.fn() } as never}
      confirm={{ isPending: false, isError: false, mutate: vi.fn() } as never}
      revoke={{ isPending: false, isError: false, mutate: vi.fn() } as never}
    />,
  );
}

describe("web build-time daemon protocol switch", () => {
  afterEach(() => {
    cleanup();
  });

  it("defaults to proto when VITE_SIGO_DAEMON_PROTOCOL is unset", () => {
    expect(DAEMON_PROTOCOL).toBe("proto");
  });

  it("negotiates hello over local mux in proto mode", async () => {
    const server = startLocalMuxProtoServer((rpc) => {
      rpc.handleUnary(EnvironmentService.method.hello, (req) => ({
        protocolVersion: 1,
        appVersion: "2.0.0",
        features: req.features,
        daemon: {
          environmentId: "env-web-local",
          appVersion: "2.0.0",
          protocolVersions: [1],
          features: [],
          pid: 4321,
          startedAtMs: 1_790_000_000_000,
          host: "cli",
        },
        degraded: [],
      }));
    });

    const session = environmentProtocolSession(
      environmentHello("1.0.0"),
      createProtoLocalProtocolExchange(
        () => "http://127.0.0.1:9999",
        () => server.carrier,
      ),
    );

    await expect(session.ready()).resolves.toEqual({
      kind: "compatible",
      protocolVersion: 1,
      features: [],
    });
    await server.close();
  });

  it("shows the update client prompt when proto hello returns an update_client trailer", async () => {
    const server = startLocalMuxProtoServer((rpc) => {
      rpc.handleUnary(EnvironmentService.method.hello, () => {
        throw new DaemonRpcError(
          StatusCode.FAILED_PRECONDITION,
          UPDATE_CLIENT_DOMAIN_CODE,
          "Daemon requires newer client",
          { daemon_version: "2.4.0" },
        );
      });
    });

    const session = environmentProtocolSession(
      environmentHello("1.0.0"),
      createProtoLocalProtocolExchange(
        () => "http://127.0.0.1:9999",
        () => server.carrier,
      ),
    );

    let caught: unknown;
    try {
      await session.ready();
    } catch (error) {
      caught = error;
    }

    expect(caught).toBeInstanceOf(EnvironmentUpdateRequired);
    const update = caught as EnvironmentUpdateRequired;
    expect(update.action).toBe("update_client");
    expect(update.daemonVersion).toBe("2.4.0");

    renderUpdatePrompt(update, false);
    expect(
      screen.getByText("Reload this page to get the latest version of Sigo."),
    ).toBeInTheDocument();
    await server.close();
  });

  it("shows the update daemon prompt when proto hello returns an update_daemon trailer", async () => {
    const server = startLocalMuxProtoServer((rpc) => {
      rpc.handleUnary(EnvironmentService.method.hello, () => {
        throw new DaemonRpcError(
          StatusCode.FAILED_PRECONDITION,
          UPDATE_DAEMON_DOMAIN_CODE,
          "Client requires newer daemon",
          { daemon_version: "0.9.0" },
        );
      });
    });

    const session = environmentProtocolSession(
      environmentHello("2.0.0"),
      createProtoLocalProtocolExchange(
        () => "http://127.0.0.1:9999",
        () => server.carrier,
      ),
    );

    let caught: unknown;
    try {
      await session.ready();
    } catch (error) {
      caught = error;
    }

    expect(caught).toBeInstanceOf(EnvironmentUpdateRequired);
    const update = caught as EnvironmentUpdateRequired;
    expect(update.action).toBe("update_daemon");
    expect(update.daemonVersion).toBe("0.9.0");

    renderUpdatePrompt(update, true);
    expect(screen.getByRole("heading", { name: "Update this computer" })).toBeInTheDocument();
    expect(
      screen.getByText("Update the Computer service (0.9.0) to connect from this device."),
    ).toBeInTheDocument();
    await server.close();
  });

  it("maps failed loopback WS upgrade + 403 probe to EnvironmentHelloRefused(403)", async () => {
    const failingCarrier = (): Carrier => {
      throw new Error("Loopback channel closed.");
    };
    const fetch403 = vi.fn(
      async () => new Response(JSON.stringify({ error: "local_owner_required" }), { status: 403 }),
    ) as unknown as typeof fetch;

    const exchange = createProtoLocalProtocolExchange(
      () => "http://127.0.0.1:9999",
      failingCarrier,
      fetch403,
    );

    await expect(
      exchange(environmentHello("1.0.0"), new AbortController().signal),
    ).rejects.toBeInstanceOf(EnvironmentHelloRefused);
    expect(fetch403).toHaveBeenCalledTimes(1);
  });

  it("streams snapshot, delta, and heartbeat events over local mux in proto mode", async () => {
    const server = startLocalMuxProtoServer((rpc) => {
      rpc.handleServerStream(EnvironmentStreamService.method.streamEnvironment, async function* () {
        yield {
          event: {
            case: "snapshot" as const,
            value: {
              revision: 1,
              generation: 1,
              reason: EnvironmentSnapshotReason.INITIAL,
              directory: {
                environmentId: "env-local-proto",
                name: "This computer",
                freshness: DirectoryFreshness.FRESH,
                cores: [
                  {
                    coreId: "core-1",
                    name: "",
                    freshness: DirectoryFreshness.FRESH,
                    terminals: [
                      {
                        address: "t7",
                        name: "probe",
                        title: "probe",
                        state: "live",
                        chatHook: false,
                      },
                    ],
                  },
                ],
              },
              localCore: {
                state: LocalCoreConnectionState.CONNECTED,
                generation: 1,
                freshness: DirectoryFreshness.FRESH,
                lastSyncedAtMs: 1_790_000_000_000,
              },
              machines: [],
            },
          },
        };
        yield {
          event: {
            case: "heartbeat" as const,
            value: {
              revision: 1,
              generation: 1,
              atMs: 1_790_000_015_000,
            },
          },
        };
      });
    });

    const events = [];
    for await (const ev of openProtoLocalEnvironmentStream(
      new URL("http://127.0.0.1:9999"),
      new AbortController().signal,
      () => server.carrier,
    )) {
      events.push(ev);
    }
    expect(events).toHaveLength(2);
    expect(events[0]).toMatchObject({
      kind: "snapshot",
      revision: 1,
      directory: { environmentId: "env-local-proto" },
      localCore: { state: "connected", freshness: "fresh" },
    });
    expect(events[1]).toMatchObject({ kind: "heartbeat", revision: 1 });
    await server.close();
  });

  it("maps core_unavailable stream trailer to TopicUnavailable and 403 probe to LocalOwnerRequired", async () => {
    const server = startLocalMuxProtoServer((rpc) => {
      rpc.handleServerStream(EnvironmentStreamService.method.streamEnvironment, () => {
        throw new DaemonRpcError(
          StatusCode.UNAVAILABLE,
          "core_unavailable",
          "No reachable herdr-core instance.",
        );
      });
    });

    const drain = async () => {
      for await (const _ev of openProtoLocalEnvironmentStream(
        new URL("http://127.0.0.1:9999"),
        new AbortController().signal,
        () => server.carrier,
      )) {
        // Expect error before first event.
      }
    };
    await expect(drain()).rejects.toBeInstanceOf(TopicUnavailable);
    await server.close();

    const failingCarrier = (): Carrier => {
      throw new Error("Loopback channel closed.");
    };
    const fetch403 = vi.fn(
      async () => new Response(JSON.stringify({ error: "local_owner_required" }), { status: 403 }),
    ) as unknown as typeof fetch;

    const drainUnauthorized = async () => {
      for await (const _ev of openProtoLocalEnvironmentStream(
        new URL("http://127.0.0.1:9999"),
        new AbortController().signal,
        failingCarrier,
        fetch403,
      )) {
        // Expect LocalOwnerRequired.
      }
    };
    await expect(drainUnauthorized()).rejects.toBeInstanceOf(LocalOwnerRequired);
  });
});

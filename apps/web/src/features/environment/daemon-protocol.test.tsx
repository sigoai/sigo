import {
  createDaemonRpcServer,
  DaemonRpcError,
  DOMAIN_CODES,
  EnvironmentService,
  StatusCode,
  type DaemonRpcServer,
} from "@sigo/daemon-protocol";
import {
  EnvironmentHelloRefused,
  environmentProtocolSession,
  EnvironmentUpdateRequired,
} from "@sigo/environment/client";
import { environmentHello } from "@sigo/environment/contract";
import { createMemoryCarrierPair, openLocalSession, type Carrier } from "@sigo/secure-channel";
import { describe, expect, it, vi } from "vitest";

import { createProtoLocalProtocolExchange } from "./daemon-protocol.ts";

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

describe("web Protobuf daemon protocol", () => {
  it("negotiates hello over local mux", async () => {
    const server = startLocalMuxProtoServer((rpc) => {
      rpc.handleUnary(EnvironmentService.method.hello, (req) => ({
        protocolVersion: 13,
        appVersion: "2.0.0",
        features: req.features,
        daemon: {
          environmentId: "env-web-local",
          appVersion: "2.0.0",
          protocolVersions: [13],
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
      protocolVersion: 13,
      features: [],
    });
    await server.close();
  });

  it("throws EnvironmentUpdateRequired(update_client) when proto hello returns an update_client trailer", async () => {
    const server = startLocalMuxProtoServer((rpc) => {
      rpc.handleUnary(EnvironmentService.method.hello, () => {
        throw new DaemonRpcError(
          StatusCode.FAILED_PRECONDITION,
          DOMAIN_CODES.UPDATE_CLIENT,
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
    await server.close();
  });

  it("throws EnvironmentUpdateRequired(update_daemon) when proto hello returns an update_daemon trailer", async () => {
    const server = startLocalMuxProtoServer((rpc) => {
      rpc.handleUnary(EnvironmentService.method.hello, () => {
        throw new DaemonRpcError(
          StatusCode.FAILED_PRECONDITION,
          DOMAIN_CODES.UPDATE_DAEMON,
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
});

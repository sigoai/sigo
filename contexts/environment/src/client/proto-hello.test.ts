import {
  createDaemonRpcServer,
  DaemonRpcError,
  DegradedCapabilityCode,
  DOMAIN_CODES,
  EnvironmentService,
  StatusCode,
  type DaemonRpcServer,
} from "@sigo/daemon-protocol";
import { createMemoryCarrierPair, openLocalSession, type Carrier } from "@sigo/secure-channel";
import { describe, expect, it } from "vitest";

import { environmentHello } from "../protocol.ts";
import { exchangeProtoEnvironmentHello, requestProtoEnvironmentHello } from "./proto-hello.ts";
import { EnvironmentHelloRefused, EnvironmentUpdateRequired } from "./protocol-session.ts";

function createTestProtoEndpoint(setup: (server: DaemonRpcServer) => void): {
  carrier: Carrier;
  close(): Promise<void>;
} {
  const [clientCarrier, serverCarrier] = createMemoryCarrierPair();
  const serverReady = openLocalSession(serverCarrier, "responder").then((session) => {
    const server = createDaemonRpcServer(session);
    setup(server);
    return session;
  });
  return {
    carrier: clientCarrier,
    async close() {
      const session = await serverReady;
      session.close();
    },
  };
}

describe("proto-hello adapter", () => {
  it("negotiates compatible hello over local mux and preserves degraded capabilities", async () => {
    const endpoint = createTestProtoEndpoint((server) => {
      server.handleUnary(EnvironmentService.method.hello, () => ({
        protocolVersion: 12,
        appVersion: "2.0.0",
        features: [],
        daemon: {
          environmentId: "env-local",
          appVersion: "2.0.0",
          protocolVersions: [12],
          features: [],
          pid: 777,
          startedAtMs: 1_790_000_000_000,
          host: "cli",
        },
        degraded: [
          {
            module: "core",
            code: DegradedCapabilityCode.CORE_UNAVAILABLE,
            message: "herdr-core not found",
            recoveryAction: "Start hc",
          },
        ],
      }));
    });

    const clientSession = await openLocalSession(endpoint.carrier, "initiator");
    const result = await exchangeProtoEnvironmentHello(
      clientSession,
      environmentHello("1.5.0"),
      AbortSignal.timeout(5_000),
    );
    expect(result.protocol).toEqual({ kind: "compatible", protocolVersion: 12, features: [] });
    expect(result.raw.daemon?.pid).toBe(777);
    expect(result.raw.degraded[0]?.code).toBe(DegradedCapabilityCode.CORE_UNAVAILABLE);

    clientSession.close();
    await endpoint.close();
  });

  it("maps update_client and update_daemon trailers to EnvironmentUpdateRequired", async () => {
    for (const { domainCode, action, daemonVersion, message } of [
      {
        domainCode: DOMAIN_CODES.UPDATE_CLIENT,
        action: "update_client",
        daemonVersion: "3.1.0",
        message: "Update Sigo on this device",
      },
      {
        domainCode: DOMAIN_CODES.UPDATE_DAEMON,
        action: "update_daemon",
        daemonVersion: "0.8.0",
        message: "Update the Computer service",
      },
    ] as const) {
      const endpoint = createTestProtoEndpoint((server) => {
        server.handleUnary(EnvironmentService.method.hello, () => {
          throw new DaemonRpcError(
            StatusCode.FAILED_PRECONDITION,
            domainCode,
            `Incompatible (${domainCode})`,
            { daemon_version: daemonVersion },
          );
        });
      });

      await expect(
        requestProtoEnvironmentHello(
          () => endpoint.carrier,
          environmentHello("1.0.0"),
          AbortSignal.timeout(5_000),
        ),
      ).rejects.toSatisfy((error: unknown) => {
        expect(error).toBeInstanceOf(EnvironmentUpdateRequired);
        const update = error as EnvironmentUpdateRequired;
        expect(update.message).toContain(message);
        expect(update.action).toBe(action);
        expect(update.daemonVersion).toBe(daemonVersion);
        return true;
      });
      await endpoint.close();
    }
  });

  it("maps UNAUTHENTICATED trailer to EnvironmentHelloRefused(403)", async () => {
    const endpoint = createTestProtoEndpoint((server) => {
      server.handleUnary(EnvironmentService.method.hello, () => {
        throw new DaemonRpcError(
          StatusCode.UNAUTHENTICATED,
          "local_owner_required",
          "Unauthorized",
        );
      });
    });

    await expect(
      requestProtoEnvironmentHello(
        () => endpoint.carrier,
        environmentHello("1.0.0"),
        AbortSignal.timeout(5_000),
      ),
    ).rejects.toSatisfy((error: unknown) => {
      expect(error).toBeInstanceOf(EnvironmentHelloRefused);
      expect((error as EnvironmentHelloRefused).status).toBe(403);
      return true;
    });
    await endpoint.close();
  });
});

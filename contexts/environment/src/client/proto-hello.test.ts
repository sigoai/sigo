import {
  createDaemonRpcServer,
  DaemonRpcError,
  DegradedCapabilityCode,
  EnvironmentService,
  StatusCode,
  UPDATE_CLIENT_DOMAIN_CODE,
  UPDATE_DAEMON_DOMAIN_CODE,
  type DaemonRpcServer,
} from "@sigo/daemon-protocol";
import { createMemoryCarrierPair, openLocalSession, type Carrier } from "@sigo/secure-channel";
import { describe, expect, it } from "vitest";

import { environmentHello } from "../protocol.ts";
import {
  exchangeProtoEnvironmentHello,
  parseDaemonProtocol,
  requestProtoEnvironmentHello,
} from "./proto-hello.ts";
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
  it("defaults daemon protocol mode to orpc unless explicitly set to proto", () => {
    expect(parseDaemonProtocol(undefined)).toBe("orpc");
    expect(parseDaemonProtocol("")).toBe("orpc");
    expect(parseDaemonProtocol("orpc")).toBe("orpc");
    expect(parseDaemonProtocol("other")).toBe("orpc");
    expect(parseDaemonProtocol("proto")).toBe("proto");
  });

  it("negotiates compatible hello over local mux and preserves degraded capabilities", async () => {
    const endpoint = createTestProtoEndpoint((server) => {
      server.handleUnary(EnvironmentService.method.hello, () => ({
        protocolVersion: 1,
        appVersion: "2.0.0",
        features: [],
        daemon: {
          environmentId: "env-local",
          appVersion: "2.0.0",
          protocolVersions: [1],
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
    expect(result.protocol).toEqual({ kind: "compatible", protocolVersion: 1, features: [] });
    expect(result.raw.daemon?.pid).toBe(777);
    expect(result.raw.degraded[0]?.code).toBe(DegradedCapabilityCode.CORE_UNAVAILABLE);

    clientSession.close();
    await endpoint.close();
  });

  it("maps update_client and update_daemon trailers to EnvironmentUpdateRequired", async () => {
    for (const { domainCode, action, daemonVersion } of [
      { domainCode: UPDATE_CLIENT_DOMAIN_CODE, action: "update_client", daemonVersion: "3.1.0" },
      { domainCode: UPDATE_DAEMON_DOMAIN_CODE, action: "update_daemon", daemonVersion: "0.8.0" },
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

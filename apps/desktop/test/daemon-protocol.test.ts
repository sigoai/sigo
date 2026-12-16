import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

import {
  createDaemonRpcServer,
  DaemonRpcError,
  EnvironmentService,
  StatusCode,
  TerminalDirectoryService,
  UPDATE_CLIENT_DOMAIN_CODE,
  UPDATE_DAEMON_DOMAIN_CODE,
  type DaemonRpcServer,
} from "@sigo/daemon-protocol";
import {
  assertEnvironmentCurrent,
  EnvironmentUpdateRequired,
} from "@sigo/environment/protocol-session";
import { createMemoryCarrierPair, openLocalSession, type Carrier } from "@sigo/secure-channel";
import { afterEach, describe, expect, it } from "vitest";

import { HostDaemonClient } from "../src/host-daemon-client.ts";
import { serveWorkbenchApi } from "../src/workbench-protocol.ts";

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

function makeTempStateDirectory(): { stateDirectory: string; close(): void } {
  const stateDirectory = mkdtempSync(join(tmpdir(), "sigo-desktop-proto-"));
  return {
    stateDirectory,
    close() {
      rmSync(stateDirectory, { recursive: true, force: true });
    },
  };
}

describe("desktop Unix socket proto daemon protocol", () => {
  const cleanups: (() => Promise<void> | void)[] = [];

  afterEach(async () => {
    while (cleanups.length > 0) {
      await cleanups.pop()?.();
    }
  });

  it("negotiates hello over local mux before dispatching requests and caches hello on the session", async () => {
    const temp = makeTempStateDirectory();
    cleanups.push(() => temp.close());

    let helloCalls = 0;
    const proto = startLocalMuxProtoServer((rpc) => {
      rpc.handleUnary(EnvironmentService.method.hello, () => {
        helloCalls++;
        return {
          protocolVersion: 1,
          appVersion: "2.0.0",
          features: [],
          daemon: {
            environmentId: "env-desktop",
            appVersion: "2.0.0",
            protocolVersions: [1],
            features: [],
            pid: 555,
            startedAtMs: 1_790_000_000_000,
            host: "desktop",
          },
          degraded: [],
        };
      });
      rpc.handleUnary(TerminalDirectoryService.method.listDirectory, () => ({
        directory: { environmentId: "env-desktop", name: "desktop", cores: [] },
      }));
    });
    cleanups.push(() => proto.close());

    const client = new HostDaemonClient({
      stateDirectory: temp.stateDirectory,
      appVersion: "1.5.0",
      openProtoCarrier: () => proto.carrier,
    });
    cleanups.push(() => client.close());
    const session = client.session();

    const first = await serveWorkbenchApi(
      new Request("app://sigo/api/terminals", { method: "POST", body: "{}" }),
      { lifetime: new AbortController(), hostDaemon: session },
    );
    expect(first.status).toBe(200);
    expect(helloCalls).toBe(1);

    // Second request reuses cached proto hello for the active Unix mux session.
    const second = await serveWorkbenchApi(
      new Request("app://sigo/api/terminals", { method: "POST", body: "{}" }),
      { lifetime: new AbortController(), hostDaemon: session },
    );
    expect(second.status).toBe(200);
    expect(helloCalls).toBe(1);
  });

  it("translates proto hello update_client and update_daemon trailers to HTTP 426 for the Desktop renderer", async () => {
    for (const { domainCode, action, daemonVersion } of [
      { domainCode: UPDATE_CLIENT_DOMAIN_CODE, action: "update_client", daemonVersion: "3.0.0" },
      { domainCode: UPDATE_DAEMON_DOMAIN_CODE, action: "update_daemon", daemonVersion: "0.7.0" },
    ] as const) {
      const temp = makeTempStateDirectory();
      cleanups.push(() => temp.close());

      const proto = startLocalMuxProtoServer((rpc) => {
        rpc.handleUnary(EnvironmentService.method.hello, () => {
          throw new DaemonRpcError(
            StatusCode.FAILED_PRECONDITION,
            domainCode,
            `Incompatible (${domainCode})`,
            { daemon_version: daemonVersion },
          );
        });
      });
      cleanups.push(() => proto.close());

      const client = new HostDaemonClient({
        stateDirectory: temp.stateDirectory,
        appVersion: "1.0.0",
        openProtoCarrier: () => proto.carrier,
      });
      cleanups.push(() => client.close());

      const response = await serveWorkbenchApi(
        new Request("app://sigo/api/terminals", { method: "POST", body: "{}" }),
        { lifetime: new AbortController(), hostDaemon: client.session() },
      );

      expect(response.status).toBe(426);
      await expect(assertEnvironmentCurrent(response)).rejects.toSatisfy((error: unknown) => {
        expect(error).toBeInstanceOf(EnvironmentUpdateRequired);
        const update = error as EnvironmentUpdateRequired;
        expect(update.action).toBe(action);
        expect(update.daemonVersion).toBe(daemonVersion);
        return true;
      });
    }
  });
});

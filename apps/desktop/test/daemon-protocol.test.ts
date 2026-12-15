import { mkdtempSync, rmSync } from "node:fs";
import { createServer, type Server } from "node:http";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { LocalOwnerAuth } from "@sigo/access/server";
import {
  createDaemonRpcServer,
  DaemonRpcError,
  EnvironmentService,
  StatusCode,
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

import { daemonProtocol } from "../src/daemon-protocol.ts";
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

async function startStubLoopbackDaemon(): Promise<{
  stateDirectory: string;
  server: Server;
  close(): Promise<void>;
}> {
  const stateDirectory = mkdtempSync(join(tmpdir(), "sigo-desktop-proto-"));
  const server = createServer((req, res) => {
    if (req.url === "/api/local/session") {
      res.writeHead(200, {
        "Content-Type": "application/json",
        "Set-Cookie": "sigo_local=test-cookie; HttpOnly; SameSite=Strict",
      });
      res.end(JSON.stringify({ ok: true }));
      return;
    }
    if (req.url === "/api/terminals") {
      res.writeHead(200, { "Content-Type": "application/json" });
      res.end(JSON.stringify({ cores: [] }));
      return;
    }
    res.writeHead(404);
    res.end();
  });
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  const address = server.address();
  if (!address || typeof address === "string") throw new Error("Failed to bind loopback port.");
  new LocalOwnerAuth(stateDirectory).publish(new URL(`http://127.0.0.1:${address.port}`));
  return {
    stateDirectory,
    server,
    async close() {
      await new Promise<void>((resolve) => server.close(() => resolve()));
      rmSync(stateDirectory, { recursive: true, force: true });
    },
  };
}

describe("desktop build-time daemon protocol switch", () => {
  const cleanups: (() => Promise<void>)[] = [];

  afterEach(async () => {
    while (cleanups.length > 0) {
      await cleanups.pop()?.();
    }
  });

  it("defaults to proto when VITE_SIGO_DAEMON_PROTOCOL is unset", () => {
    expect(daemonProtocol()).toBe("proto");
  });

  it("forwards requests directly in default orpc mode without invoking proto hello", async () => {
    const stub = await startStubLoopbackDaemon();
    cleanups.push(() => stub.close());

    let protoOpened = false;
    const client = new HostDaemonClient({
      stateDirectory: stub.stateDirectory,
      appVersion: "1.0.0",
      protocol: "orpc",
      openProtoCarrier() {
        protoOpened = true;
        throw new Error("Should not open proto carrier in orpc mode");
      },
    });
    const response = await serveWorkbenchApi(
      new Request("app://sigo/api/terminals", { method: "POST", body: "{}" }),
      { lifetime: new AbortController(), hostDaemon: client.session() },
    );

    expect(response.status).toBe(200);
    expect(await response.json()).toEqual({ cores: [] });
    expect(protoOpened).toBe(false);
  });

  it("negotiates hello over local mux in proto mode before forwarding requests", async () => {
    const stub = await startStubLoopbackDaemon();
    cleanups.push(() => stub.close());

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
    });
    cleanups.push(() => proto.close());

    const client = new HostDaemonClient({
      stateDirectory: stub.stateDirectory,
      appVersion: "1.5.0",
      protocol: "proto",
      openProtoCarrier: () => proto.carrier,
    });
    const session = client.session();

    const first = await serveWorkbenchApi(
      new Request("app://sigo/api/terminals", { method: "POST", body: "{}" }),
      { lifetime: new AbortController(), hostDaemon: session },
    );
    expect(first.status).toBe(200);
    expect(helloCalls).toBe(1);

    // Second request reuses cached proto hello for the same credential.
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
      const stub = await startStubLoopbackDaemon();
      cleanups.push(() => stub.close());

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
        stateDirectory: stub.stateDirectory,
        appVersion: "1.0.0",
        protocol: "proto",
        openProtoCarrier: () => proto.carrier,
      });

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

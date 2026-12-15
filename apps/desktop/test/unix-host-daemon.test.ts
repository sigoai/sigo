import { chmodSync, mkdtempSync, rmSync } from "node:fs";
import { createServer } from "node:net";
import { join } from "node:path";

import {
  createDaemonRpcServer,
  EnvironmentService,
  type DaemonRpcServer,
} from "@sigo/daemon-protocol";
import { openLocalSession } from "@sigo/secure-channel";
import { afterEach, describe, expect, it } from "vitest";

import { findServingHostDaemon, HostDaemonClient } from "../src/host-daemon-client.ts";
import { DesktopUnixDaemonConnection } from "../src/unix-daemon-connection.ts";
import { UnixHostDaemon } from "../src/unix-host-daemon.ts";
import { createUnixSocketCarrier } from "../src/unix-socket-carrier.ts";
import { DAEMON_SOCKET_FILE } from "../src/unix-socket-path.ts";
import { serveWorkbenchApi } from "../src/workbench-protocol.ts";

describe("UnixHostDaemon and proto HostDaemonClient endpoints", () => {
  const cleanups: (() => Promise<void> | void)[] = [];

  afterEach(async () => {
    while (cleanups.length > 0) {
      await cleanups.pop()?.();
    }
  });

  function makeTempDir(prefix: string): string {
    const dir = mkdtempSync(join("/tmp", `${prefix}-`));
    chmodSync(dir, 0o700);
    cleanups.push(() => rmSync(dir, { recursive: true, force: true }));
    return dir;
  }

  async function startMockUnixDaemon(stateDirectory: string, pid: number) {
    const socketPath = join(stateDirectory, DAEMON_SOCKET_FILE);
    const sessions: { close(): void }[] = [];
    const register = (rpc: DaemonRpcServer) => {
      rpc.handleUnary(EnvironmentService.method.hello, () => ({
        protocolVersion: 1,
        appVersion: "1.0.0",
        features: [],
        daemon: {
          environmentId: "env-proto-unix",
          appVersion: "1.0.0",
          protocolVersions: [1],
          features: [],
          pid,
          startedAtMs: 1_700_000_000_000 + pid,
          host: "cli",
        },
        degraded: [],
      }));
      rpc.handleUnary(EnvironmentService.method.status, () => ({
        daemon: {
          environmentId: "env-proto-unix",
          appVersion: "1.0.0",
          protocolVersions: [1],
          features: [],
          pid,
          startedAtMs: 1_700_000_000_000 + pid,
          host: "cli",
        },
        linkState: "not_linked",
        serviceOrigin: "",
        trustedDevices: 0,
        workbenchOrigin: "http://127.0.0.1:4321",
        degraded: [],
      }));
    };
    const server = createServer((socket) => {
      const carrier = createUnixSocketCarrier(socket, new AbortController().signal);
      void openLocalSession(carrier, "responder").then((session) => {
        sessions.push(session);
        register(createDaemonRpcServer(session));
      });
    });
    await new Promise<void>((resolve, reject) => {
      server.once("error", reject);
      server.listen(socketPath, resolve);
    });
    chmodSync(socketPath, 0o600);
    return {
      async stop() {
        for (const session of sessions) session.close();
        await new Promise<void>((resolve) => server.close(() => resolve()));
        rmSync(socketPath, { force: true });
      },
    };
  }

  it("serves /api/companion, /api/environment, /api/protocol/hello, and 404 /api/onboarding over Unix socket without loopback credentials", async () => {
    const stateDir = makeTempDir("sigo-uclient");
    const mock = await startMockUnixDaemon(stateDir, 4444);
    cleanups.push(() => mock.stop());

    const holder = await findServingHostDaemon(
      stateDir,
      AbortSignal.timeout(5_000),
      "1.0.0",
      "proto",
    );
    expect(holder).toEqual({ host: "cli", pid: 4444, startedAt: 1_700_000_004_444 });

    const client = new HostDaemonClient({
      stateDirectory: stateDir,
      appVersion: "1.0.0",
      protocol: "proto",
    });
    cleanups.push(() => client.close());
    const window = { lifetime: new AbortController(), hostDaemon: client.session() };

    const companion = await serveWorkbenchApi(
      new Request("sigo-local://workbench/api/companion", { method: "POST", body: "{}" }),
      window,
    );
    expect(companion.status).toBe(200);
    expect(await companion.json()).toEqual({
      host: "cli",
      pid: 4444,
      startedAt: 1_700_000_004_444,
    });

    const localEnv = await serveWorkbenchApi(
      new Request("sigo-local://workbench/api/environment", { method: "POST", body: "{}" }),
      window,
    );
    expect(localEnv.status).toBe(200);
    expect(await localEnv.json()).toMatchObject({ id: "env-proto-unix" });

    const hello = await serveWorkbenchApi(
      new Request("sigo-local://workbench/api/protocol/hello", { method: "POST", body: "{}" }),
      window,
    );
    expect(hello.status).toBe(200);
    expect(await hello.json()).toMatchObject({
      result: { kind: "compatible", protocolVersion: 1 },
    });

    const removed = await serveWorkbenchApi(
      new Request("sigo-local://workbench/api/onboarding", { method: "POST", body: "{}" }),
      window,
    );
    expect(removed.status).toBe(404);
    expect(await removed.json()).toEqual({ error: "not_found" });
  });

  it("keeps UnixHostDaemon serving true with zero disconnect notifications across daemon restart", async () => {
    const stateDir = makeTempDir("sigo-uhost");
    const first = await startMockUnixDaemon(stateDir, 5001);
    cleanups.push(() => first.stop());

    const connection = new DesktopUnixDaemonConnection({
      stateDirectory: stateDir,
      appVersion: "1.0.0",
      silentReconnectGraceMs: 5_000,
    });
    const observedServing: boolean[] = [];
    const host = new UnixHostDaemon({
      connection,
      onChange: () => observedServing.push(host.serving),
    });
    cleanups.push(() => host.detach());

    let reconnects = 0;
    connection.onReconnect(() => {
      reconnects += 1;
    });

    host.launch();
    await host.whenServing(AbortSignal.timeout(5_000));
    expect(host.serving).toBe(true);
    expect(host.state).toEqual({ state: "running" });

    // Clear initial launch transitions; now restart daemon and confirm zero disconnect notifications.
    observedServing.length = 0;
    await first.stop();
    const second = await startMockUnixDaemon(stateDir, 5002);
    cleanups.push(() => second.stop());

    await expect.poll(() => reconnects, { timeout: 5_000 }).toBeGreaterThanOrEqual(1);
    expect(host.serving).toBe(true);
    expect(host.state).toEqual({ state: "running" });
    expect(observedServing).toEqual([]);
  });
});

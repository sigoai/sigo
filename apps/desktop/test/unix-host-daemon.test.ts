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

import { findServingHostDaemon } from "../src/host-daemon-client.ts";
import { DesktopUnixDaemonConnection } from "../src/unix-daemon-connection.ts";
import { UnixHostDaemon } from "../src/unix-host-daemon.ts";
import { createUnixSocketCarrier } from "../src/unix-socket-carrier.ts";
import { DAEMON_SOCKET_FILE } from "../src/unix-socket-path.ts";

describe("UnixHostDaemon", () => {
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

  it("discovers the serving daemon over its Unix socket without loopback credentials", async () => {
    const stateDir = makeTempDir("sigo-uclient");
    const mock = await startMockUnixDaemon(stateDir, 4444);
    cleanups.push(() => mock.stop());

    expect(await findServingHostDaemon(stateDir, AbortSignal.timeout(5_000), "1.0.0")).toEqual({
      host: "cli",
      pid: 4444,
      startedAt: 1_700_000_004_444,
    });
  });

  it("adopts an externally started CLI daemon as external without spawning a duplicate", async () => {
    const stateDir = makeTempDir("sigo-uext");
    const mock = await startMockUnixDaemon(stateDir, 8888);
    cleanups.push(() => mock.stop());

    const connection = new DesktopUnixDaemonConnection({
      stateDirectory: stateDir,
      appVersion: "1.0.0",
    });
    const host = new UnixHostDaemon({
      connection,
      onChange: () => {},
      spawnDaemon: {
        executable: "/nonexistent/must-not-be-spawned",
        stateDirectory: stateDir,
      },
    });
    cleanups.push(() => host.stop());

    host.launch();
    await host.whenServing(AbortSignal.timeout(4_000));
    await expect
      .poll(() => host.state)
      .toEqual({
        state: "external",
        holder: { host: "cli", pid: 8888, startedAt: 1_700_000_008_888 },
      });
    expect(host.ownsChild).toBe(false);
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

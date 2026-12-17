import { spawn } from "node:child_process";
import { once } from "node:events";
import { chmodSync, existsSync, mkdirSync, mkdtempSync, rmSync } from "node:fs";
import { createServer, type Server } from "node:net";
import { join } from "node:path";
import { fileURLToPath } from "node:url";

import {
  createDaemonRpcServer,
  createProto,
  DaemonDescriptorSchema,
  DaemonRpcError,
  EnvironmentService,
  StatusCode,
  UPDATE_CLIENT_DOMAIN_CODE,
  UPDATE_DAEMON_DOMAIN_CODE,
  type DaemonRpcServer,
} from "@sigo/daemon-protocol";
import { EnvironmentUpdateRequired } from "@sigo/environment/protocol-session";
import { openLocalSession } from "@sigo/secure-channel";
import { afterEach, describe, expect, it } from "vitest";

import { DesktopUnixDaemonConnection } from "../src/unix-daemon-connection.ts";
import { createUnixSocketCarrier } from "../src/unix-socket-carrier.ts";
import { DAEMON_SOCKET_FILE, resolveDaemonSocketEndpoint } from "../src/unix-socket-path.ts";

const REPO_ROOT = fileURLToPath(new URL("../../..", import.meta.url));
const RUST_SIGO_BIN = process.env["SIGO_TEST_CLI"] ?? join(REPO_ROOT, "target", "release", "sigo");
const HAS_RUST_SIGO = existsSync(RUST_SIGO_BIN);

interface RunningRustDaemon {
  readonly pid: number;
  readonly origin: string;
  stop(): Promise<void>;
}

async function startRustDaemon(stateDir: string, homeDir: string): Promise<RunningRustDaemon> {
  const child = spawn(RUST_SIGO_BIN, ["daemon", "run"], {
    env: {
      PATH: process.env["PATH"] ?? "",
      HOME: homeDir,
      SIGO_STATE_DIR: stateDir,
      SIGO_PORT: "0",
      // Point HC_SOCKET at a non-existent path inside the temp root so daily core is never touched.
      HC_SOCKET: join(homeDir, "isolated-missing-core.sock"),
    },
    stdio: ["ignore", "pipe", "pipe"],
  });

  let stdout = "";
  let stderr = "";
  child.stdout.setEncoding("utf8");
  child.stderr.setEncoding("utf8");
  child.stderr.on("data", (chunk: string) => {
    stderr += chunk;
  });

  const origin = await new Promise<string>((resolve, reject) => {
    const timer = setTimeout(
      () =>
        reject(new Error(`Rust daemon did not become ready. stdout=${stdout} stderr=${stderr}`)),
      15_000,
    );
    child.once("error", (error) => {
      clearTimeout(timer);
      reject(error);
    });
    child.once("exit", (code) => {
      clearTimeout(timer);
      reject(new Error(`Rust daemon exited early (${code}). stderr=${stderr}`));
    });
    child.stdout.on("data", (chunk: string) => {
      stdout += chunk;
      const match = /Listening at (http:\/\/127\.0\.0\.1:\d+)\n/.exec(stdout);
      if (match?.[1]) {
        clearTimeout(timer);
        resolve(match[1]);
      }
    });
  });

  if (child.pid === undefined) throw new Error("Rust daemon PID missing.");
  const pid = child.pid;
  return {
    pid,
    origin,
    async stop() {
      if (child.exitCode === null && child.signalCode === null) {
        const exited = once(child, "exit");
        child.kill("SIGTERM");
        const killer = setTimeout(() => child.kill("SIGKILL"), 5_000);
        try {
          await exited;
        } finally {
          clearTimeout(killer);
        }
      }
    },
  };
}

async function startMockUnixDaemon(
  stateDirectory: string,
  setup: (rpc: DaemonRpcServer) => void,
): Promise<{
  server: Server;
  connectionCount(): number;
  stop(): Promise<void>;
}> {
  let connections = 0;
  const socketPath = join(stateDirectory, DAEMON_SOCKET_FILE);
  const sessions: { close(): void }[] = [];
  const server = createServer((socket) => {
    connections += 1;
    const carrier = createUnixSocketCarrier(socket, new AbortController().signal);
    void openLocalSession(carrier, "responder").then((session) => {
      sessions.push(session);
      const rpc = createDaemonRpcServer(session);
      setup(rpc);
    });
  });
  await new Promise<void>((resolve, reject) => {
    server.once("error", reject);
    server.listen(socketPath, resolve);
  });
  chmodSync(socketPath, 0o600);
  return {
    server,
    connectionCount: () => connections,
    async stop() {
      for (const session of sessions) session.close();
      await new Promise<void>((resolve) => server.close(() => resolve()));
      rmSync(socketPath, { force: true });
    },
  };
}

describe("DesktopUnixDaemonConnection", () => {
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

  it("multiplexes hello, status, and diagnostics over a single Unix socket and reconnects silently across restart", async () => {
    const stateDir = makeTempDir("sigo-uconn");
    let generation = 1;

    const registerHandlers = (rpc: DaemonRpcServer, pid: number) => {
      const daemonFeatures = ["status", "diagnostics", "terminal-records-v7"];
      rpc.handleUnary(EnvironmentService.method.hello, (req) => ({
        protocolVersion: 1,
        appVersion: "1.0.0",
        features: req.features.filter((f) => daemonFeatures.includes(f)),
        daemon: {
          environmentId: "env-mock",
          appVersion: "1.0.0",
          protocolVersions: [1],
          features: daemonFeatures,
          pid,
          startedAtMs: 1_700_000_000_000 + pid,
          host: "cli",
        },
        degraded: [],
      }));
      rpc.handleUnary(EnvironmentService.method.status, () => ({
        daemon: {
          environmentId: "env-mock",
          appVersion: "1.0.0",
          protocolVersions: [1],
          features: ["status", "diagnostics"],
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
      rpc.handleUnary(EnvironmentService.method.diagnostics, () =>
        createProto(EnvironmentService.method.diagnostics.output, {
          daemon: createProto(DaemonDescriptorSchema, {
            environmentId: "env-mock",
            appVersion: "1.0.0",
            protocolVersions: [1],
            features: ["status", "diagnostics"],
            pid,
            startedAtMs: 1_700_000_000_000 + pid,
            host: "cli",
          }),
          degraded: [],
        }),
      );
    };

    const firstDaemon = await startMockUnixDaemon(stateDir, (rpc) => registerHandlers(rpc, 1001));
    cleanups.push(() => firstDaemon.stop());

    const conn = new DesktopUnixDaemonConnection({
      stateDirectory: stateDir,
      appVersion: "1.0.0",
      graceMs: 5_000,
    });
    cleanups.push(() => conn.close());

    const servingChanges: boolean[] = [];
    let reconnects = 0;
    conn.onStateChange(() => {
      if (servingChanges.at(-1) !== conn.serving) servingChanges.push(conn.serving);
    });
    conn.onStateChange(({ status }, previous) => {
      if (status === "connected" && previous.status === "reconnecting") reconnects += 1;
    });
    conn.start();

    const hello = await conn.hello(AbortSignal.timeout(5_000));
    expect(hello.raw.daemon?.pid).toBe(1001);
    const status1 = await conn.status(AbortSignal.timeout(5_000));
    expect(status1.daemon?.pid).toBe(1001);
    const diag = await conn.diagnostics(AbortSignal.timeout(5_000));
    expect(diag.daemon?.pid).toBe(1001);
    // All three RPCs share ONE Unix socket connection!
    expect(firstDaemon.connectionCount()).toBe(1);
    expect(servingChanges).toEqual([true]);

    // Simulate daemon restart: stop first daemon, wait briefly, start second daemon.
    await firstDaemon.stop();
    generation += 1;
    const secondDaemon = await startMockUnixDaemon(stateDir, (rpc) =>
      registerHandlers(rpc, 1000 + generation),
    );
    cleanups.push(() => secondDaemon.stop());

    await expect.poll(() => reconnects, { timeout: 5_000 }).toBeGreaterThanOrEqual(1);
    const status2 = await conn.status(AbortSignal.timeout(5_000));
    expect(status2.daemon?.pid).toBe(1002);
    // Silent reconnect: zero `false` disconnect notifications emitted!
    expect(servingChanges).toEqual([true]);
  });

  it("retries a hello that exceeds its RPC deadline", async () => {
    const stateDir = makeTempDir("sigo-deadline");
    let hellos = 0;
    const mock = await startMockUnixDaemon(stateDir, (rpc) => {
      rpc.handleUnary(EnvironmentService.method.hello, () => {
        hellos += 1;
        if (hellos === 1) return new Promise(() => {});
        return { protocolVersion: 1, appVersion: "1.0.0", features: [], degraded: [] };
      });
    });
    cleanups.push(() => mock.stop());

    const conn = new DesktopUnixDaemonConnection({
      stateDirectory: stateDir,
      appVersion: "1.0.0",
      rpcDeadlineMs: 200,
    });
    cleanups.push(() => conn.close());

    const hello = await conn.hello(AbortSignal.timeout(4_000));
    expect(hello.raw.protocolVersion).toBe(1);
    expect(hellos).toBeGreaterThanOrEqual(2);
  });

  it("propagates update_client and update_daemon immediately without retrying", async () => {
    for (const { domainCode, expectedAction } of [
      { domainCode: UPDATE_CLIENT_DOMAIN_CODE, expectedAction: "update_client" },
      { domainCode: UPDATE_DAEMON_DOMAIN_CODE, expectedAction: "update_daemon" },
    ] as const) {
      const stateDir = makeTempDir("sigo-upd");
      const mock = await startMockUnixDaemon(stateDir, (rpc) => {
        rpc.handleUnary(EnvironmentService.method.hello, () => {
          throw new DaemonRpcError(StatusCode.FAILED_PRECONDITION, domainCode, "mismatch", {
            daemon_version: "2.5.0",
          });
        });
      });
      cleanups.push(() => mock.stop());

      const conn = new DesktopUnixDaemonConnection({
        stateDirectory: stateDir,
        appVersion: "1.0.0",
      });
      cleanups.push(() => conn.close());

      await expect(conn.hello(AbortSignal.timeout(3_000))).rejects.toSatisfy((error: unknown) => {
        expect(error).toBeInstanceOf(EnvironmentUpdateRequired);
        const update = error as EnvironmentUpdateRequired;
        expect(update.action).toBe(expectedAction);
        expect(update.daemonVersion).toBe("2.5.0");
        return true;
      });
    }
  });

  it.skipIf(!HAS_RUST_SIGO)(
    "connects directly to real Rust sigo daemon over Unix socket for hello, status, diagnostics, and silent restart reconnect",
    async () => {
      const home = makeTempDir("sigo-rust-home");
      const stateDir = join(home, "state");
      mkdirSync(stateDir, { mode: 0o700 });

      const first = await startRustDaemon(stateDir, home);
      cleanups.push(() => first.stop());

      const conn = new DesktopUnixDaemonConnection({
        stateDirectory: stateDir,
        appVersion: "0.1.0",
        graceMs: 10_000,
      });
      cleanups.push(() => conn.close());

      const servingChanges: boolean[] = [];
      let reconnects = 0;
      conn.onStateChange(() => {
        if (servingChanges.at(-1) !== conn.serving) servingChanges.push(conn.serving);
      });
      conn.onStateChange(({ status }, previous) => {
        if (status === "connected" && previous.status === "reconnecting") reconnects += 1;
      });
      conn.start();

      const hello = await conn.hello(AbortSignal.timeout(5_000));
      expect(hello.raw.protocolVersion).toBe(1);
      expect(hello.raw.daemon?.pid).toBe(first.pid);

      const status1 = await conn.status(AbortSignal.timeout(5_000));
      expect(status1.daemon?.pid).toBe(first.pid);
      expect(status1.workbenchOrigin).toBe(first.origin);
      expect(status1.linkState).toBe("not_linked");

      const diagnostics = await conn.diagnostics(AbortSignal.timeout(5_000));
      expect(diagnostics.daemon?.pid).toBe(first.pid);
      expect(servingChanges).toEqual([true]);

      // Restart the real Rust daemon on the same state directory: Desktop silently reconnects.
      await first.stop();
      const second = await startRustDaemon(stateDir, home);
      cleanups.push(() => second.stop());

      await expect.poll(() => reconnects, { timeout: 10_000 }).toBeGreaterThanOrEqual(1);
      const status2 = await conn.status(AbortSignal.timeout(5_000));
      expect(status2.daemon?.pid).toBe(second.pid);
      expect(status2.daemon?.pid).not.toBe(first.pid);
      expect(servingChanges).toEqual([true]);
    },
    30_000,
  );

  it.skipIf(!HAS_RUST_SIGO)(
    "uses the short private fallback socket directory when SIGO_STATE_DIR exceeds sun_path limit against real Rust sigo daemon",
    async () => {
      const home = makeTempDir("sigo-rust-long");
      const longStateDir = join(
        home,
        "deep_nested_segment_one_1234567890_abcdef",
        "deep_nested_segment_two_1234567890_abcdef",
        "state_directory",
      );
      mkdirSync(longStateDir, { recursive: true, mode: 0o700 });
      chmodSync(longStateDir, 0o700);

      const endpoint = resolveDaemonSocketEndpoint(longStateDir);
      expect(endpoint.isFallback).toBe(true);

      const daemon = await startRustDaemon(longStateDir, home);
      cleanups.push(() => daemon.stop());

      const conn = new DesktopUnixDaemonConnection({
        stateDirectory: longStateDir,
        appVersion: "0.1.0",
      });
      cleanups.push(() => conn.close());

      const hello = await conn.hello(AbortSignal.timeout(5_000));
      expect(hello.raw.protocolVersion).toBe(1);
      expect(hello.raw.daemon?.pid).toBe(daemon.pid);

      const status = await conn.status(AbortSignal.timeout(5_000));
      expect(status.daemon?.pid).toBe(daemon.pid);
      expect(status.workbenchOrigin).toBe(daemon.origin);
    },
    30_000,
  );
});

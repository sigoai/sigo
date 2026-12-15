import { spawn } from "node:child_process";
import { once } from "node:events";
import { chmodSync, existsSync, mkdirSync, mkdtempSync, rmSync } from "node:fs";
import { createServer } from "node:net";
import { join } from "node:path";
import { fileURLToPath } from "node:url";

import {
  createDaemonRpcClient,
  createDaemonRpcServer,
  decodeOpenHeader,
  EnvironmentService,
} from "@sigo/daemon-protocol";
import { openLocalSession, type Carrier } from "@sigo/secure-channel";
import { afterEach, describe, expect, it } from "vitest";

import { DesktopUnixDaemonConnection } from "../src/unix-daemon-connection.ts";
import {
  bridgeRendererMuxPort,
  bridgeRendererRecordsPort,
  METHOD_TERMINAL_RECORDS,
  type MuxBridgePort,
} from "../src/unix-mux-bridge.ts";
import { createUnixSocketCarrier } from "../src/unix-socket-carrier.ts";
import { DAEMON_SOCKET_FILE } from "../src/unix-socket-path.ts";

const REPO_ROOT = fileURLToPath(new URL("../../..", import.meta.url));
const RUST_SIGO_BIN = process.env["SIGO_TEST_CLI"] ?? join(REPO_ROOT, "target", "release", "sigo");
const HAS_RUST_SIGO = existsSync(RUST_SIGO_BIN);

/** In-process `MessagePortMain`-compatible pair for testing the main<->renderer bridge without Electron. */
function createStubPortPair(): [MuxBridgePort, MuxBridgePort] {
  function makeEnd(): MuxBridgePort & {
    deliver(data: unknown): void;
    deliverClose(): void;
    peer?: ReturnType<typeof makeEnd>;
  } {
    const messageListeners = new Set<(event: { data: unknown }) => void>();
    const closeListeners = new Set<() => void>();
    const queue: unknown[] = [];
    let started = false;
    let closed = false;

    const end: MuxBridgePort & {
      deliver(data: unknown): void;
      deliverClose(): void;
      peer?: ReturnType<typeof makeEnd>;
    } = {
      postMessage(message: unknown) {
        if (closed) return;
        const payload = message instanceof Uint8Array ? new Uint8Array(message) : message;
        queueMicrotask(() => end.peer?.deliver(payload));
      },
      on(
        event: "message" | "close",
        listener: ((event: { data: unknown }) => void) | (() => void),
      ) {
        if (event === "message") {
          messageListeners.add(listener);
        } else {
          closeListeners.add(listener as () => void);
        }
      },
      start() {
        if (started) return;
        started = true;
        while (queue.length > 0) {
          if (closed) break;
          const data = queue.shift();
          for (const listener of messageListeners) listener({ data });
        }
      },
      close() {
        if (closed) return;
        closed = true;
        queueMicrotask(() => end.peer?.deliverClose());
        for (const listener of closeListeners) listener();
        messageListeners.clear();
        closeListeners.clear();
      },
      deliver(data: unknown) {
        if (closed) return;
        if (!started) {
          queue.push(data);
          return;
        }
        for (const listener of messageListeners) listener({ data });
      },
      deliverClose() {
        if (closed) return;
        closed = true;
        for (const listener of closeListeners) listener();
        messageListeners.clear();
        closeListeners.clear();
      },
    };
    return end;
  }

  const a = makeEnd();
  const b = makeEnd();
  a.peer = b;
  b.peer = a;
  return [a, b];
}

function rendererPortCarrier(port: MuxBridgePort): Carrier {
  const messageListeners = new Set<(bytes: Uint8Array<ArrayBuffer>) => void>();
  const closeListeners = new Set<(reason?: unknown) => void>();
  let closed: Error | undefined;
  const close = (reason?: unknown) => {
    if (closed) return;
    closed = reason instanceof Error ? reason : new Error("Renderer port closed.");
    for (const listener of closeListeners) listener(closed);
    messageListeners.clear();
    closeListeners.clear();
    port.postMessage(null);
    port.close();
  };
  port.on("message", ({ data }) => {
    if (closed) return;
    if (data === null) return close();
    if (!(data instanceof Uint8Array)) return close(new Error("Invalid port frame."));
    const copy = new Uint8Array(new ArrayBuffer(data.byteLength));
    copy.set(data);
    for (const listener of messageListeners) listener(copy);
  });
  port.on("close", () => close());
  return {
    maxFrameSize: 64 * 1024,
    async open() {
      if (closed) throw closed;
      port.start();
    },
    async writable() {
      if (closed) throw closed;
    },
    async send(bytes) {
      if (closed) throw closed;
      port.postMessage(bytes);
    },
    close,
    onClose(listener) {
      if (closed) listener(closed);
      else closeListeners.add(listener);
      return () => closeListeners.delete(listener);
    },
    onMessage(listener) {
      messageListeners.add(listener);
      return () => messageListeners.delete(listener);
    },
  };
}

async function startRustDaemon(stateDir: string, homeDir: string) {
  const child = spawn(RUST_SIGO_BIN, ["daemon", "run"], {
    env: {
      PATH: process.env["PATH"] ?? "",
      HOME: homeDir,
      SIGO_STATE_DIR: stateDir,
      SIGO_PORT: "0",
      HC_SOCKET: join(homeDir, "isolated-missing-core.sock"),
    },
    stdio: ["ignore", "pipe", "pipe"],
  });
  let stdout = "";
  child.stdout.setEncoding("utf8");
  const origin = await new Promise<string>((resolve, reject) => {
    const timer = setTimeout(() => reject(new Error("Rust daemon start timeout")), 15_000);
    child.once("error", reject);
    child.once("exit", (code) => reject(new Error(`Rust daemon exited: ${code}`)));
    child.stdout.on("data", (chunk: string) => {
      stdout += chunk;
      const match = /Listening at (http:\/\/127\.0\.0\.1:\d+)\n/.exec(stdout);
      if (match?.[1]) {
        clearTimeout(timer);
        resolve(match[1]);
      }
    });
  });
  return {
    pid: child.pid!,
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

describe("unix-mux-bridge", () => {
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

  it("bridges renderer mux RPCs and raw terminal records streams onto a single shared Unix socket connection", async () => {
    const stateDir = makeTempDir("sigo-bridge");
    const socketPath = join(stateDir, DAEMON_SOCKET_FILE);
    let unixConnections = 0;
    const recordsEchoed: string[] = [];

    const server = createServer((socket) => {
      unixConnections += 1;
      const carrier = createUnixSocketCarrier(socket, new AbortController().signal);
      void openLocalSession(carrier, "responder").then((session) => {
        let rpcListener:
          | ((stream: Parameters<Parameters<typeof session.onStream>[0]>[0]) => void)
          | undefined;
        const demuxedSession: typeof session = {
          authenticated: session.authenticated,
          closed: session.closed,
          reply: session.reply,
          peerDevice: session.peerDevice,
          openStream: (opts) => session.openStream(opts),
          close: (reason) => session.close(reason),
          onStream(listener) {
            rpcListener = listener;
            return () => {
              if (rpcListener === listener) rpcListener = undefined;
            };
          },
        };
        const rpc = createDaemonRpcServer(demuxedSession);
        rpc.handleUnary(EnvironmentService.method.hello, () => ({
          protocolVersion: 1,
          appVersion: "1.0.0",
          features: [],
          daemon: {
            environmentId: "env-bridge",
            appVersion: "1.0.0",
            protocolVersions: [1],
            features: [],
            pid: 7777,
            startedAtMs: 1_700_000_000_000,
            host: "cli",
          },
          degraded: [],
        }));
        rpc.handleUnary(EnvironmentService.method.status, () => ({
          daemon: {
            environmentId: "env-bridge",
            appVersion: "1.0.0",
            protocolVersions: [1],
            features: [],
            pid: 7777,
            startedAtMs: 1_700_000_000_000,
            host: "cli",
          },
          linkState: "not_linked",
          serviceOrigin: "",
          trustedDevices: 0,
          workbenchOrigin: "http://127.0.0.1:1234",
          degraded: [],
        }));
        session.onStream((stream) => {
          const header = decodeOpenHeader(stream.options.metadata);
          if (header.method === METHOD_TERMINAL_RECORDS) {
            void (async () => {
              try {
                for await (const frame of stream.messages) {
                  recordsEchoed.push(new TextDecoder().decode(frame));
                  await stream.send(frame);
                }
                stream.close();
              } catch {
                // Stream closed by client teardown.
              }
            })();
          } else {
            rpcListener?.(stream);
          }
        });
      });
    });
    await new Promise<void>((resolve, reject) => {
      server.once("error", reject);
      server.listen(socketPath, resolve);
    });
    chmodSync(socketPath, 0o600);
    cleanups.push(() => new Promise<void>((resolve) => server.close(() => resolve())));

    const connection = new DesktopUnixDaemonConnection({
      stateDirectory: stateDir,
      appVersion: "1.0.0",
    });
    cleanups.push(() => connection.close());

    const lifetime = new AbortController();
    cleanups.push(() => lifetime.abort());

    // 1. Bridge renderer RPC mux port onto the shared Unix connection.
    const [mainMuxPort, rendererMuxPort] = createStubPortPair();
    const muxBridgeReady = bridgeRendererMuxPort(mainMuxPort, connection, lifetime.signal);
    const rendererSession = await openLocalSession(
      rendererPortCarrier(rendererMuxPort),
      "initiator",
    );
    cleanups.push(() => rendererSession.close());
    await muxBridgeReady;

    const rendererRpc = createDaemonRpcClient(rendererSession, { acceptServerStreams: false });
    cleanups.push(() => rendererRpc.dispose());

    const [helloReply, statusReply] = await Promise.all([
      rendererRpc.unary(
        EnvironmentService.method.hello,
        { protocolVersions: [1], appVersion: "1.0.0", features: [] },
        { signal: AbortSignal.timeout(5_000) },
      ),
      rendererRpc.unary(
        EnvironmentService.method.status,
        {},
        { signal: AbortSignal.timeout(5_000) },
      ),
    ]);
    expect(helloReply.daemon?.pid).toBe(7777);
    expect(statusReply.daemon?.pid).toBe(7777);

    // 2. Bridge renderer terminal records port onto the SAME shared Unix connection.
    const [mainRecordsPort, rendererRecordsPort] = createStubPortPair();
    await bridgeRendererRecordsPort(mainRecordsPort, connection, lifetime.signal);

    const echoed = new Promise<Uint8Array>((resolve) => {
      rendererRecordsPort.on("message", ({ data }) => {
        if (data instanceof Uint8Array) resolve(data);
      });
    });
    rendererRecordsPort.start();
    // oxlint-disable-next-line unicorn/require-post-message-target-origin -- MessagePortMain.postMessage has no targetOrigin parameter.
    rendererRecordsPort.postMessage(new TextEncoder().encode("rev7-frame"));
    const received = await echoed;
    expect(new TextDecoder().decode(received)).toBe("rev7-frame");
    expect(recordsEchoed).toEqual(["rev7-frame"]);
    rendererRecordsPort.close();

    // Main + renderer RPCs + renderer terminal records ALL multiplexed over ONE Unix socket!
    expect(unixConnections).toBe(1);
  });

  it.skipIf(!HAS_RUST_SIGO)(
    "bridges renderer MessagePort RPCs (hello, status, diagnostics) to real Rust sigo daemon over one Unix socket",
    async () => {
      const home = makeTempDir("sigo-bridge-rust");
      const stateDir = join(home, "state");
      mkdirSync(stateDir, { mode: 0o700 });

      const daemon = await startRustDaemon(stateDir, home);
      cleanups.push(() => daemon.stop());

      const connection = new DesktopUnixDaemonConnection({
        stateDirectory: stateDir,
        appVersion: "0.1.0",
      });
      cleanups.push(() => connection.close());

      const lifetime = new AbortController();
      cleanups.push(() => lifetime.abort());

      const [mainPort, rendererPort] = createStubPortPair();
      const bridgeReady = bridgeRendererMuxPort(mainPort, connection, lifetime.signal);
      const rendererSession = await openLocalSession(
        rendererPortCarrier(rendererPort),
        "initiator",
      );
      cleanups.push(() => rendererSession.close());
      await bridgeReady;

      const rendererRpc = createDaemonRpcClient(rendererSession, { acceptServerStreams: false });
      cleanups.push(() => rendererRpc.dispose());

      const hello = await rendererRpc.unary(
        EnvironmentService.method.hello,
        { protocolVersions: [1], appVersion: "0.1.0", features: ["status"] },
        { signal: AbortSignal.timeout(5_000) },
      );
      expect(hello.protocolVersion).toBe(1);
      expect(hello.daemon?.pid).toBe(daemon.pid);

      const status = await rendererRpc.unary(
        EnvironmentService.method.status,
        {},
        { signal: AbortSignal.timeout(5_000) },
      );
      expect(status.daemon?.pid).toBe(daemon.pid);
      expect(status.workbenchOrigin).toBe(daemon.origin);

      const diag = await rendererRpc.unary(
        EnvironmentService.method.diagnostics,
        {},
        { signal: AbortSignal.timeout(5_000) },
      );
      expect(diag.daemon?.pid).toBe(daemon.pid);
    },
    30_000,
  );
});

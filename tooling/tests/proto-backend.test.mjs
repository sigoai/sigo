import assert from "node:assert/strict";
import { mkdtempSync, rmSync } from "node:fs";
import net from "node:net";
import { join } from "node:path";

import { afterEach, describe, expect, test } from "vitest";

import {
  decodeUpstreamRecord,
  encodeTerminalRecords,
  TERMINAL_RECORDS_VERSION,
  TerminalRecordReader,
} from "../../contexts/terminals/src/contract.ts";
import {
  CoreHealthState,
  CoreSourceKind,
  RelayHealthState,
  TerminalService,
} from "../../packages/daemon-protocol/src/gen/index.ts";
import {
  createDaemonRpcServer,
  decodeOpenHeader,
  EnvironmentService,
  StatusCode,
} from "../../packages/daemon-protocol/src/index.ts";
import { openLocalSession } from "../../packages/secure-channel/src/index.ts";
import { rustDaemonSocketPath } from "./host-daemon-fixture.ts";
import {
  attachUnixSocketCarrier,
  connectProtoLocalDaemon,
  createProtoBackendRegistry,
  createUnixSocketCarrier,
  isProtoTestBackend,
  ProtoBackendNotImplementedError,
  resolveTestDaemonProtocol,
  TERMINAL_RECORDS_MUX_METHOD,
} from "./proto-backend/index.ts";
import {
  activeWorkerPids,
  RUST_STATE_DIR_NAME,
  rustRuntimeStoreDir,
  rustStateDir,
  stagedReleaseBinary,
  stageWorkerRelease,
} from "./worker-upgrade-fixture.ts";

const tempRoots = [];

function makeTempDir(prefix) {
  const dir = mkdtempSync(join("/tmp", prefix));
  tempRoots.push(dir);
  return dir;
}

afterEach(() => {
  while (tempRoots.length > 0) {
    const dir = tempRoots.pop();
    if (dir) rmSync(dir, { recursive: true, force: true });
  }
});

describe("test daemon protocol switch", () => {
  test("defaults to proto and honors explicit orpc opt-out", () => {
    expect(resolveTestDaemonProtocol({})).toBe("proto");
    expect(isProtoTestBackend({})).toBe(true);

    expect(resolveTestDaemonProtocol({ SIGO_TEST_DAEMON_PROTOCOL: "orpc" })).toBe("orpc");
    expect(isProtoTestBackend({ SIGO_TEST_DAEMON_PROTOCOL: "orpc" })).toBe(false);

    expect(resolveTestDaemonProtocol({ SIGO_TEST_DAEMON_PROTOCOL: "proto" })).toBe("proto");
    expect(isProtoTestBackend({ SIGO_TEST_DAEMON_PROTOCOL: "proto" })).toBe(true);

    expect(resolveTestDaemonProtocol({ VITE_SIGO_DAEMON_PROTOCOL: "orpc" })).toBe("orpc");
    expect(
      resolveTestDaemonProtocol({
        SIGO_TEST_DAEMON_PROTOCOL: "orpc",
        VITE_SIGO_DAEMON_PROTOCOL: "proto",
      }),
    ).toBe("orpc");

    expect(() => resolveTestDaemonProtocol({ SIGO_TEST_DAEMON_PROTOCOL: "grpc" })).toThrow(
      /SIGO_TEST_DAEMON_PROTOCOL/,
    );
  });
});

describe("unix socket carrier and local proto daemon client", () => {
  test("frames fragmented and coalesced messages over a real Unix socket", async () => {
    const dir = makeTempDir("sigo-proto-carrier-");
    const socketPath = join(dir, "carrier.sock");
    const receivedOnServer = [];

    const server = net.createServer((socket) => {
      const carrier = attachUnixSocketCarrier(socket);
      carrier.onMessage((frame) => {
        receivedOnServer.push(frame);
        void carrier.send(frame);
      });
    });

    await new Promise((resolve) => server.listen(socketPath, resolve));
    try {
      const client = createUnixSocketCarrier(socketPath);
      const receivedOnClient = [];
      let resolveAll;
      const allReceived = new Promise((resolve) => {
        resolveAll = resolve;
      });
      client.onMessage((frame) => {
        receivedOnClient.push(frame);
        if (receivedOnClient.length === 3) resolveAll();
      });

      await client.open();
      const first = new Uint8Array([1, 2, 3, 4]);
      const second = new Uint8Array(12_000).fill(0x5a);
      const third = new Uint8Array([9, 8, 7]);
      await Promise.all([client.send(first), client.send(second), client.send(third)]);
      await allReceived;

      expect(receivedOnServer.map((item) => item.length)).toEqual([4, 12_000, 3]);
      expect(Buffer.from(receivedOnClient[0])).toEqual(Buffer.from(first));
      expect(Buffer.from(receivedOnClient[1])).toEqual(Buffer.from(second));
      expect(Buffer.from(receivedOnClient[2])).toEqual(Buffer.from(third));

      client.close();
    } finally {
      await new Promise((resolve) => server.close(resolve));
    }
  });

  test("executes hello, status, diagnostics, catalog, and raw terminal records over Unix socket mux", async () => {
    const stateDir = makeTempDir("sigo-proto-rpc-");
    const socketPath = rustDaemonSocketPath(stateDir);
    const activeSessions = [];
    let observedRecordsMethod = "";
    let observedRecordsCompressible = true;

    const server = net.createServer((socket) => {
      void (async () => {
        const carrier = attachUnixSocketCarrier(socket);
        const session = await openLocalSession(carrier, "responder");
        activeSessions.push(session);

        // Route raw terminal records streams directly while delegating RPC streams to createDaemonRpcServer.
        let rpcListener;
        const rpcSessionProxy = {
          authenticated: session.authenticated,
          closed: session.closed,
          reply: session.reply,
          peerDevice: session.peerDevice,
          openStream: (options) => session.openStream(options),
          close: (reason) => session.close(reason),
          onStream(listener) {
            rpcListener = listener;
            return () => {
              if (rpcListener === listener) rpcListener = undefined;
            };
          },
        };

        const rpc = createDaemonRpcServer(rpcSessionProxy);

        rpc.handleUnary(EnvironmentService.method.hello, (request) => ({
          protocolVersion: request.protocolVersions[0] ?? 1,
          appVersion: "0.0.0-rust-test",
          features: ["terminal-records-v7"],
          daemon: {
            environmentId: "local-test-env",
            appVersion: "0.0.0-rust-test",
            protocolVersions: [1],
            features: ["terminal-records-v7"],
            pid: process.pid,
            startedAtMs: 1_700_000_000_000,
            host: "test-host",
          },
          degraded: [],
        }));

        rpc.handleUnary(EnvironmentService.method.status, () => ({
          daemon: {
            environmentId: "local-test-env",
            appVersion: "0.0.0-rust-test",
            protocolVersions: [1],
            features: ["terminal-records-v7"],
            pid: process.pid,
            startedAtMs: 1_700_000_000_000,
            host: "test-host",
          },
          linkState: "not_linked",
          serviceOrigin: "",
          trustedDevices: 0,
          workbenchOrigin: "http://127.0.0.1:43210",
          degraded: [],
        }));

        rpc.handleUnary(EnvironmentService.method.diagnostics, () => ({
          daemon: {
            environmentId: "local-test-env",
            appVersion: "0.0.0-rust-test",
            protocolVersions: [1],
            features: ["terminal-records-v7"],
            pid: process.pid,
            startedAtMs: 1_700_000_000_000,
            host: "test-host",
          },
          core: {
            state: CoreHealthState.REACHABLE,
            source: CoreSourceKind.EXPLICIT,
          },
          relay: RelayHealthState.UNCONFIGURED,
          degraded: [],
        }));

        rpc.handleUnary(TerminalService.method.listCatalog, () => ({
          environmentId: "local-test-env",
          name: "This computer",
          targets: [
            {
              id: "core-1",
              name: "Local core",
              socketPath: "/tmp/core.sock",
              status: "ready",
              terminals: [{ address: "t7", name: "probe", title: "probe", state: "running" }],
              spaces: [],
            },
          ],
        }));

        session.onStream((stream) => {
          const header = decodeOpenHeader(stream.options.metadata);
          if (header.method === TERMINAL_RECORDS_MUX_METHOD) {
            observedRecordsMethod = header.method;
            observedRecordsCompressible = stream.options.compressible !== false;
            void (async () => {
              try {
                await stream.send(
                  encodeTerminalRecords([
                    { kind: "hello", version: TERMINAL_RECORDS_VERSION, maxRecordBytes: 65_600 },
                  ]),
                );
                const reader = new TerminalRecordReader(decodeUpstreamRecord);
                for await (const chunk of stream.messages) {
                  for (const record of reader.push(chunk)) {
                    if (record.kind === "mount") {
                      await stream.send(
                        encodeTerminalRecords([
                          { kind: "mounted", mountId: record.mountId },
                          {
                            kind: "output",
                            mountId: record.mountId,
                            data: Buffer.from("KEYS[]", "utf8"),
                          },
                        ]),
                      );
                    } else if (record.kind === "take") {
                      await stream.send(
                        encodeTerminalRecords([
                          {
                            kind: "control",
                            mountId: record.mountId,
                            epoch: 1,
                            takeId: record.takeId,
                            take: "taken",
                            owner: "self",
                            viewers: [],
                          },
                        ]),
                      );
                    }
                  }
                }
              } catch {
                // Client closed or reset the records stream cleanly.
              }
            })();
            return;
          }
          rpcListener?.(stream);
        });
      })();
    });

    await new Promise((resolve) => server.listen(socketPath, resolve));
    const client = await connectProtoLocalDaemon(stateDir);
    try {
      const hello = await client.hello();
      expect(hello.protocolVersion).toBe(1);
      expect(hello.daemon?.environmentId).toBe("local-test-env");

      const status = await client.status();
      expect(status.linkState).toBe("not_linked");
      expect(status.workbenchOrigin).toBe("http://127.0.0.1:43210");

      const diagnostics = await client.diagnostics();
      expect(diagnostics.core?.state).toBe(CoreHealthState.REACHABLE);
      expect(diagnostics.relay).toBe(RelayHealthState.UNCONFIGURED);

      const catalog = await client.listCatalog();
      expect(catalog.targets[0]?.id).toBe("core-1");

      const channel = await client.openTerminalRecords();
      try {
        channel.send(
          {
            kind: "mount",
            mountId: 1,
            visible: true,
            reference: { environmentId: "local-test-env", coreId: "core-1", address: "t7" },
          },
          { kind: "take", mountId: 1, takeId: 1, cols: 80, rows: 24 },
        );
        const control = await channel.control(1, 1);
        expect(control.take).toBe("taken");
        expect(channel.output(1).toString("utf8")).toBe("KEYS[]");
        expect(observedRecordsMethod).toBe(TERMINAL_RECORDS_MUX_METHOD);
        expect(observedRecordsCompressible).toBe(false);
      } finally {
        channel.close();
      }

      // Slice registry default handlers and custom slice extension contract.
      const registry = createProtoBackendRegistry();
      const terminalsRes = await registry.dispatchLocalOwner(
        { stateDirectory: stateDir, origin: "http://127.0.0.1:43210" },
        "/api/terminals",
        {},
      );
      expect(terminalsRes.status).toBe(200);
      const directory = await terminalsRes.json();
      expect(directory.environmentId).toBe("local-test-env");
      expect(directory.cores[0]?.terminals[0]?.address).toBe("t7");

      await assert.rejects(
        () =>
          registry.dispatchLocalOwner(
            { stateDirectory: stateDir, origin: "http://127.0.0.1:43210" },
            "/api/bots/create",
            { name: "Sentinel" },
          ),
        ProtoBackendNotImplementedError,
      );

      registry.registerLocalOwnerRoute("/api/bots/create", async (_ctx, body) =>
        Response.json({ bot: { id: "bot_1", name: body.name } }),
      );
      const customRes = await registry.dispatchLocalOwner(
        { stateDirectory: stateDir, origin: "http://127.0.0.1:43210" },
        "/api/bots/create",
        { name: "Sentinel" },
      );
      expect(customRes.status).toBe(200);
      expect(await customRes.json()).toEqual({ bot: { id: "bot_1", name: "Sentinel" } });
      expect(StatusCode.OK).toBe(1);
    } finally {
      client.close();
      for (const session of activeSessions) session.close();
      await new Promise((resolve) => server.close(resolve));
    }
  });
});

describe("worker-upgrade-fixture Rust state and runtime store layout", () => {
  test("stages releases under .sigo-host/runtime and parses both legacy and Rust runtime logs", () => {
    const home = makeTempDir("sigo-rust-runtime-store-");
    expect(rustStateDir(home, {})).toBe(join(home, RUST_STATE_DIR_NAME));
    expect(rustStateDir(home, { SIGO_STATE_DIR: "/tmp/custom-state" })).toBe("/tmp/custom-state");
    expect(rustRuntimeStoreDir(home, {})).toBe(join(home, RUST_STATE_DIR_NAME, "runtime"));
    expect(rustRuntimeStoreDir(home, { SIGO_RUNTIME_DIR: "/tmp/custom-rt" })).toBe(
      "/tmp/custom-rt",
    );

    const staged = stageWorkerRelease(home, "0.2.0-broken", false, {});
    expect(staged).toContain(join(RUST_STATE_DIR_NAME, "runtime", "versions", "0.2.0-broken"));
    expect(stagedReleaseBinary(home, {})).toBe(staged);

    expect(
      activeWorkerPids(
        "Runtime worker active (pid 101).\nRuntime process active (pid 202).\n",
        "Runtime",
      ),
    ).toEqual([101, 202]);
  });
});

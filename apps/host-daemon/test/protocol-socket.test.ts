import { lstat, mkdtemp, rm } from "node:fs/promises";
import { join } from "node:path";

import { createORPCClient } from "@orpc/client";
import { RPCLink } from "@orpc/client/websocket";
import type { ContractRouterClient } from "@orpc/contract";
import { ENVIRONMENT_RPC_PATH } from "@sigo/environment/contract";
import { expect, test } from "vitest";
import { WebSocket } from "ws";

import { CLI_AGENT_FEATURE } from "../src/cli-agent-contract.ts";
import { CLI_WORKBENCH_FEATURE } from "../src/cli-workbench-contract.ts";
import { startHostDaemon } from "../src/daemon.ts";
import type { nativeProtocolContract } from "../src/native-protocol-contract.ts";
import { environmentSocketPath } from "../src/protocol-client.ts";
import { REMOTE_COMPUTER_FEATURE } from "../src/remote-computer-contract.ts";

test("Unix socket negotiation is private, scoped to each connection, and gates status", async () => {
  const directory = await mkdtemp("/tmp/sigo-native-hello-");
  try {
    const stateDirectory = join(directory, "a".repeat(110));
    const result = await startHostDaemon({
      host: "desktop",
      appVersion: "2.0.0",
      stateDirectory,
      port: 0,
      coreSockets: [join(directory, "missing-core.sock")],
    });
    if (result.kind !== "started") throw new Error("Expected a newly started Host daemon.");
    const path = environmentSocketPath(stateDirectory);
    try {
      expect((await lstat(path)).mode & 0o777).toBe(0o600);
      const compatible = { protocolVersion: [1, 2], appVersion: "3.0.0", features: ["preview"] };
      const incompatible = { protocolVersion: [2], appVersion: "3.0.0", features: [] };
      const remoteRequest = {
        action: "connect" as const,
        service: "http://127.0.0.1:1",
        id: "48680a19-0890-4a01-9b00-a98109f0fdf0",
        generation: "legacy-1",
        bearer: "fixture",
      };
      await withPeer(path, async (peer) => {
        await expect(
          peer.agentCommand({ scope: "owner", operation: { action: "list" } }),
        ).rejects.toMatchObject({ code: "PRECONDITION_FAILED" });
        await expect(peer.status(undefined)).rejects.toMatchObject({ code: "PRECONDITION_FAILED" });
        await expect(peer.hello(compatible)).resolves.toEqual({
          daemon: {
            protocolVersion: [1],
            appVersion: "2.0.0",
            features: expect.arrayContaining([
              CLI_WORKBENCH_FEATURE,
              "host-daemon-diagnostics",
              REMOTE_COMPUTER_FEATURE,
              "owner-device-command",
            ]),
          },
          result: { kind: "compatible", protocolVersion: 1, features: [] },
        });
        await expect(peer.hello(compatible)).rejects.toMatchObject({ code: "CONFLICT" });
        await expect(peer.diagnostics(undefined)).rejects.toMatchObject({
          code: "PRECONDITION_FAILED",
        });
        await expect(peer.ownerWorkbench({ kind: "catalog" })).rejects.toMatchObject({
          code: "PRECONDITION_FAILED",
        });
        await expect(peer.ownerDevice({ action: "list" })).rejects.toMatchObject({
          code: "PRECONDITION_FAILED",
        });
        await expect(peer.remoteComputer(remoteRequest)).rejects.toMatchObject({
          code: "PRECONDITION_FAILED",
        });
        await expect(peer.status(undefined)).resolves.toMatchObject({
          host: "desktop",
          pid: process.pid,
        });
      });
      await withPeer(path, async (peer) => {
        await expect(peer.diagnostics(undefined)).rejects.toMatchObject({
          code: "PRECONDITION_FAILED",
        });
        await peer.hello({ ...compatible, features: ["host-daemon-diagnostics"] });
        await expect(peer.diagnostics(undefined)).resolves.toEqual({
          core: { state: "unreachable", source: "explicit" },
          relay: "unconfigured",
        });
      });
      await withPeer(path, async (peer) => {
        await peer.hello({ ...compatible, features: ["owner-device-command"] });
        await expect(peer.ownerDevice({ action: "policy", policy: "approve" })).resolves.toEqual({
          kind: "applied",
          policy: "approve",
        });
        await expect(peer.ownerDevice({ action: "policy", policy: "trust" })).resolves.toEqual({
          kind: "error",
          code: "caller_identity_unavailable",
        });
        await expect(peer.ownerDevice({ action: "list" })).resolves.toMatchObject({
          kind: "devices",
          state: { policy: "approve" },
        });
      });
      await withPeer(path, async (peer) => {
        const supported = { ...compatible, features: [REMOTE_COMPUTER_FEATURE] };
        await expect(peer.hello(supported)).resolves.toMatchObject({
          result: { kind: "compatible", features: [REMOTE_COMPUTER_FEATURE] },
        });
        await expect(peer.remoteComputer(remoteRequest)).resolves.toEqual({
          kind: "error",
          code: "account_mismatch",
        });
      });
      await withPeer(path, async (peer) => {
        await expect(
          peer.hello({ ...compatible, features: [CLI_WORKBENCH_FEATURE] }),
        ).resolves.toMatchObject({
          result: { kind: "compatible", features: [CLI_WORKBENCH_FEATURE] },
        });
        await expect(peer.ownerWorkbench({ kind: "catalog" })).resolves.toEqual({
          kind: "unavailable",
          reason: "core_unavailable",
        });
      });
      await withPeer(path, async (peer) => {
        await expect(
          peer.hello({ ...compatible, features: [CLI_AGENT_FEATURE] }),
        ).resolves.toMatchObject({
          result: { kind: "compatible", features: [CLI_AGENT_FEATURE] },
        });
        const records = await peer.agentCommand({ scope: "owner", operation: { action: "list" } });
        const received: unknown[] = [];
        for await (const record of records) received.push(record);
        expect(received).toEqual([{ kind: "agent_error", code: "core_unavailable" }]);
        const machineWrite = await peer.agentCommand({
          scope: "owner",
          operation: {
            action: "stop",
            agent: {
              reference: { environmentId: "local", coreId: "local", address: "machine/t7" },
              createdAt: 1,
              state: "working",
              turn: 1,
              since: 1,
            },
          },
        });
        const rejected: unknown[] = [];
        for await (const record of machineWrite) rejected.push(record);
        expect(rejected).toEqual([{ kind: "error", code: "remote_write_disabled" }]);
      });
      await withPeer(path, async (peer) => {
        await expect(peer.status(undefined)).rejects.toMatchObject({ code: "PRECONDITION_FAILED" });
        await expect(peer.hello(incompatible)).resolves.toMatchObject({
          result: { kind: "incompatible", action: "update_daemon" },
        });
        await expect(peer.status(undefined)).rejects.toMatchObject({ code: "PRECONDITION_FAILED" });
      });
    } finally {
      await result.hostDaemon.stop();
    }
    await expect(lstat(path)).rejects.toMatchObject({ code: "ENOENT" });
  } finally {
    await rm(directory, { recursive: true, force: true });
  }
});

test("Host daemon starts loopback HTTP without a Unix protocol socket when process.getuid is unavailable", async () => {
  const directory = await mkdtemp("/tmp/sigo-no-getuid-");
  const descriptor = Object.getOwnPropertyDescriptor(process, "getuid");
  try {
    Object.defineProperty(process, "getuid", {
      value: undefined,
      configurable: true,
      writable: true,
    });
    const result = await startHostDaemon({
      host: "desktop",
      appVersion: "2.0.0",
      stateDirectory: directory,
      port: 0,
      coreSockets: [join(directory, "missing-core.sock")],
    });
    if (result.kind !== "started") throw new Error("Expected a newly started Host daemon.");
    try {
      expect(result.hostDaemon.port).toBeGreaterThan(0);
      expect(new URL(result.hostDaemon.localWorkbenchUrl()).origin).toBe(
        `http://127.0.0.1:${result.hostDaemon.port}`,
      );
      expect(() => environmentSocketPath(directory)).toThrow(
        "The Computer service requires Unix domain sockets.",
      );
    } finally {
      await result.hostDaemon.stop();
    }
  } finally {
    if (descriptor) Object.defineProperty(process, "getuid", descriptor);
    await rm(directory, { recursive: true, force: true });
  }
});

async function withPeer(
  path: string,
  perform: (peer: ContractRouterClient<typeof nativeProtocolContract>) => Promise<void>,
) {
  const socket = new WebSocket(`ws+unix://${path}:${ENVIRONMENT_RPC_PATH}`);
  try {
    const peer: ContractRouterClient<typeof nativeProtocolContract> = createORPCClient(
      new RPCLink({
        websocket: socket as unknown as globalThis.WebSocket,
      }),
    );
    await perform(peer);
  } finally {
    socket.close();
  }
}

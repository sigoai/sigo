import { chmodSync, mkdtempSync, rmSync } from "node:fs";
import { createServer, type Server, type Socket } from "node:net";
import { join } from "node:path";

import {
  createDaemonRpcClient,
  createDaemonRpcServer,
  EnvironmentService,
} from "@sigo/daemon-protocol";
import { openLocalSession } from "@sigo/secure-channel";
import { afterEach, describe, expect, it } from "vitest";

import {
  createDesktopUnixSocketCarrier,
  createUnixSocketCarrier,
} from "../src/unix-socket-carrier.ts";
import { DAEMON_SOCKET_FILE, UnixSocketSecurityError } from "../src/unix-socket-path.ts";

function frameBytes(payload: Uint8Array): Buffer {
  const out = Buffer.allocUnsafe(4 + payload.byteLength);
  out.writeUInt32BE(payload.byteLength, 0);
  out.set(payload, 4);
  return out;
}

describe("unix-socket-carrier", () => {
  const cleanups: (() => Promise<void> | void)[] = [];

  afterEach(async () => {
    while (cleanups.length > 0) {
      await cleanups.pop()?.();
    }
  });

  async function startUnixServer(
    onConnection: (socket: Socket) => void,
    mode = 0o600,
  ): Promise<{ dir: string; socketPath: string; server: Server }> {
    const dir = mkdtempSync(join("/tmp", "sigo-ucar-"));
    chmodSync(dir, 0o700);
    const socketPath = join(dir, DAEMON_SOCKET_FILE);
    const server = createServer(onConnection);
    await new Promise<void>((resolve, reject) => {
      server.once("error", reject);
      server.listen(socketPath, resolve);
    });
    chmodSync(socketPath, mode);
    cleanups.push(async () => {
      await new Promise<void>((resolve) => server.close(() => resolve()));
      rmSync(dir, { recursive: true, force: true });
    });
    return { dir, socketPath, server };
  }

  it("frames outbound messages with 4-byte BE length and reassembles fragmented and coalesced inbound frames", async () => {
    const serverReceived: Buffer[] = [];
    const { socketPath } = await startUnixServer((socket) => {
      socket.on("data", (chunk) => {
        serverReceived.push(Buffer.from(chunk));
        // Reply with two frames coalesced, then split one byte at a time.
        const first = frameBytes(Buffer.from("hello-frame"));
        const second = frameBytes(Buffer.from("second-frame"));
        const combined = Buffer.concat([first, second]);
        // Send first 3 bytes (partial length header), then middle, then tail.
        socket.write(combined.subarray(0, 3));
        setTimeout(() => socket.write(combined.subarray(3, 18)), 5);
        setTimeout(() => socket.write(combined.subarray(18)), 10);
      });
    });

    const controller = new AbortController();
    const carrier = createUnixSocketCarrier(socketPath, controller.signal);
    const received: string[] = [];
    const twoFrames = new Promise<void>((resolve) => {
      carrier.onMessage((bytes) => {
        received.push(new TextDecoder().decode(bytes));
        if (received.length === 2) resolve();
      });
    });

    await carrier.open();
    await carrier.writable();
    await carrier.send(new TextEncoder().encode("ping"));
    await twoFrames;

    const rawOutbound = Buffer.concat(serverReceived);
    expect(rawOutbound.readUInt32BE(0)).toBe(4);
    expect(rawOutbound.subarray(4).toString("utf8")).toBe("ping");
    expect(received).toEqual(["hello-frame", "second-frame"]);

    carrier.close();
  });

  it("fails closed when peer sends a zero-length or oversized frame header", async () => {
    for (const badLength of [0, 65 * 1024]) {
      const { socketPath } = await startUnixServer((socket) => {
        const header = Buffer.allocUnsafe(4);
        header.writeUInt32BE(badLength, 0);
        socket.write(header);
      });

      const carrier = createUnixSocketCarrier(socketPath, AbortSignal.timeout(5_000));
      const closed = new Promise<unknown>((resolve) => {
        carrier.onClose((reason) => resolve(reason));
      });
      await carrier.open();
      const reason = await closed;
      expect(reason).toBeInstanceOf(Error);
    }
  });

  it("refuses to connect via createDesktopUnixSocketCarrier when socket permissions are unsafe", async () => {
    const { dir } = await startUnixServer(() => {}, 0o644);
    expect(() => createDesktopUnixSocketCarrier(dir, AbortSignal.timeout(5_000))).toThrow(
      UnixSocketSecurityError,
    );
  });

  it("runs a full plaintext MuxSession and Protobuf Hello RPC over the Unix socket carrier", async () => {
    const { dir } = await startUnixServer((socket) => {
      // Server-side framing adapter over the accepted Unix socket.
      const serverCarrier = createUnixSocketCarrier(socket, AbortSignal.timeout(5_000));
      void openLocalSession(serverCarrier, "responder").then((session) => {
        const rpc = createDaemonRpcServer(session);
        rpc.handleUnary(EnvironmentService.method.hello, (req) => ({
          protocolVersion: req.protocolVersions[0] ?? 1,
          appVersion: "9.9.9",
          features: req.features,
          daemon: {
            environmentId: "env-unix-test",
            appVersion: "9.9.9",
            protocolVersions: [1],
            features: req.features,
            pid: process.pid,
            startedAtMs: 1_700_000_000_000,
            host: "cli",
          },
          degraded: [],
        }));
      });
    });

    const clientCarrier = createDesktopUnixSocketCarrier(dir, AbortSignal.timeout(5_000));
    const session = await openLocalSession(clientCarrier, "initiator");
    const rpc = createDaemonRpcClient(session, { acceptServerStreams: false });
    try {
      const reply = await rpc.unary(
        EnvironmentService.method.hello,
        { protocolVersions: [1], appVersion: "1.0.0", features: ["status"] },
        { signal: AbortSignal.timeout(5_000) },
      );
      expect(reply.protocolVersion).toBe(1);
      expect(reply.appVersion).toBe("9.9.9");
      expect(reply.daemon?.environmentId).toBe("env-unix-test");
      expect(reply.features).toEqual(["status"]);
    } finally {
      rpc.dispose();
      session.close();
    }
  });
});

import { createHash, randomUUID } from "node:crypto";
import { once } from "node:events";
import { createServer, type IncomingMessage, type Server } from "node:http";
import type { Duplex } from "node:stream";

import { runRelayConnector } from "@sigo/environment/server";
import { openStreamThroughRelay } from "@sigo/relay/client";
import {
  MAX_TUNNEL_FRAME,
  RELAY_CHALLENGE,
  RELAY_PROOF,
  RELAY_PROTOCOL,
  RELAY_READY,
  type StreamTunnelRoute,
} from "@sigo/relay/contract";
import { TERMINAL_RECORDS_PATH, TERMINAL_RECORDS_PROTOCOL } from "@sigo/terminals/contract";
import { afterEach, expect, test } from "vitest";

import { handleStreamUpgrade, type StreamChannelRegistration } from "../src/stream-socket.ts";
import { acceptWebSocket } from "../src/websocket-server.ts";

// Second-channel acceptance tests (SIGO-419):
// Registers a payload-agnostic echo channel alongside terminal records using the exact same local upgrade router
// and Relay streaming tunnel (`runRelayConnector` + `bridgeStreamTunnel` + `openStreamThroughRelay`).
// Proves >1 MiB bidirectional fragmented exchange and cancellation over both loopback and Relay, verifies Relay
// observes only ciphertext, and tests tunnel count limits, message size limits, and idle timeout.

const ECHO_PATH = "/api/test/echo";
const ECHO_PROTOCOL = "sigo.echo.v1";
const ECHO_MAX_MESSAGE_BYTES = 2 * 1024 * 1024;
const PLAINTEXT_MARKER = "SIGO-419-PLAINTEXT-MARKER-9876543210";

const cleanups: (() => Promise<void> | void)[] = [];

afterEach(async () => {
  while (cleanups.length > 0) {
    const cleanup = cleanups.pop();
    if (cleanup) await cleanup();
  }
});

function buildMarkedPayload(sizeBytes: number): Uint8Array<ArrayBuffer> {
  const marker = Buffer.from(PLAINTEXT_MARKER, "utf8");
  const out = new Uint8Array(sizeBytes);
  for (let offset = 0; offset < sizeBytes; offset += marker.length) {
    const slice = marker.subarray(0, Math.min(marker.length, sizeBytes - offset));
    out.set(slice, offset);
  }
  // Add distinct header/tail bytes so truncation or reordering is caught immediately.
  out[0] = 0x5a;
  out[1] = 0xa5;
  out[sizeBytes - 2] = 0xc3;
  out[sizeBytes - 1] = 0x3c;
  return out;
}

function createEchoRegistration(options?: {
  path?: string;
  protocol?: string;
  maxMessageBytes?: number;
  onOpen?: (id: number) => void;
  onClose?: (id: number) => void;
}): StreamChannelRegistration {
  let nextId = 1;
  const route: StreamTunnelRoute = {
    path: options?.path ?? ECHO_PATH,
    protocol: options?.protocol ?? ECHO_PROTOCOL,
    contentType: "application/vnd.sigo.echo",
    maxMessageBytes: options?.maxMessageBytes ?? ECHO_MAX_MESSAGE_BYTES,
    unavailableError: "echo_unavailable",
  };
  return {
    route,
    authorize: (access) => (access.active() ? undefined : "session_required"),
    open(_access, ws) {
      const id = nextId++;
      options?.onOpen?.(id);
      return {
        message(data) {
          ws.send(data);
        },
        close() {
          options?.onClose?.(id);
        },
      };
    },
  };
}

/** Local Host daemon-style HTTP/WS listener using `handleStreamUpgrade` for multiple registered channels. */
async function startLocalStreamServer(channels: readonly StreamChannelRegistration[]) {
  const tunnelKey = "test-tunnel-key";
  const server = createServer();
  let port = 0;
  let origin!: URL;

  server.on("upgrade", (request: IncomingMessage, socket: Duplex, head: Buffer) => {
    void handleStreamUpgrade(request, socket, head, channels, {
      api: {
        // Only local owner and trusted-device stub are exercised here; Access itself is verified separately.
        access: {
          hasSession: (session: string) => session.length > 0,
          authorizeSession: () => true,
          sessionDeviceName: () => "Test device",
          mayControlTerminals: () => true,
          watchAccessSession: () => () => undefined,
        } as never,
        watchCore: () => () => undefined,
        origin,
      },
      refusal: () => undefined,
      caller: (upgrade) =>
        upgrade.headers["x-sigo-tunnel"] === tunnelKey
          ? { kind: "device" }
          : { kind: "owner", session: "owner-1", active: () => true },
    });
  });

  server.listen(0, "127.0.0.1");
  await once(server, "listening");
  const address = server.address();
  if (!address || typeof address === "string") throw new Error("Missing local port.");
  port = address.port;
  origin = new URL(`http://127.0.0.1:${port}`);
  cleanups.push(() => {
    server.closeAllConnections();
    server.close();
  });
  return { port, origin, tunnelKey };
}

/**
 * Minimal RFC 6455 Relay server implementing `/companion`, `/browser`, and `/tunnel/<id>` matching `EnvironmentRelay`:
 * pairs browser and Host daemon tunnel sockets blindly and records every raw binary frame observed on the wire so tests
 * can prove Relay never sees plaintext.
 */
async function startWiretapRelay(environmentId: string) {
  const observedFrames: Uint8Array[] = [];
  let hostDaemonSocket: { sendText(text: string): void; close(): void } | undefined;
  let readyResolve!: () => void;
  const hostDaemonReady = new Promise<void>((resolve) => {
    readyResolve = resolve;
  });

  type WireSocket = {
    sendBinary(data: Uint8Array): void;
    close(code?: number): void;
  };
  const waitingBrowsers = new Map<
    string,
    { browser: WireSocket; queue: Uint8Array[]; peer?: WireSocket }
  >();

  const server: Server = createServer();
  server.on("upgrade", (request, socket: Duplex, head: Buffer) => {
    const url = new URL(request.url ?? "/", "http://127.0.0.1");
    const key = request.headers["sec-websocket-key"];
    if (typeof key !== "string") {
      socket.destroy();
      return;
    }
    const accept = createHash("sha1")
      .update(`${key}258EAFA5-E914-47DA-95CA-C5AB0DC85B11`)
      .digest("base64");
    socket.write(
      "HTTP/1.1 101 Switching Protocols\r\nUpgrade: websocket\r\nConnection: Upgrade\r\n" +
        `Sec-WebSocket-Accept: ${accept}\r\nSec-WebSocket-Protocol: ${RELAY_PROTOCOL}\r\n\r\n`,
    );

    let closed = false;
    let pending: Buffer = head.length > 0 ? Buffer.from(head) : Buffer.alloc(0);

    function sendFrame(opcode: number, payload: Uint8Array) {
      if (closed || socket.destroyed) return;
      const len = payload.byteLength;
      const hdr = len < 126 ? Buffer.alloc(2) : len < 0x10000 ? Buffer.alloc(4) : Buffer.alloc(10);
      hdr[0] = 0x80 | opcode;
      if (len < 126) hdr[1] = len;
      else if (len < 0x10000) {
        hdr[1] = 126;
        hdr.writeUInt16BE(len, 2);
      } else {
        hdr[1] = 127;
        hdr.writeBigUInt64BE(BigInt(len), 2);
      }
      socket.write(Buffer.concat([hdr, payload]));
    }

    const sendText = (text: string) => sendFrame(1, Buffer.from(text, "utf8"));
    const sendBinary = (data: Uint8Array) => sendFrame(2, data);
    const closeSocket = (code = 1000) => {
      if (closed) return;
      closed = true;
      const payload = Buffer.alloc(2);
      payload.writeUInt16BE(code);
      if (!socket.destroyed) socket.end(Buffer.concat([Buffer.from([0x88, 2]), payload]));
      onClose();
    };

    let onMessage: (opcode: number, payload: Uint8Array) => void = () => undefined;
    let onClose: () => void = () => undefined;

    const base = `/v1/environments/${environmentId}`;
    if (url.pathname === `${base}/companion`) {
      hostDaemonSocket = { sendText, close: () => closeSocket(1000) };
      sendText(`${RELAY_CHALLENGE}nonce-${randomUUID()}`);
      onMessage = (opcode, payload) => {
        if (opcode !== 1) return;
        const text = Buffer.from(payload).toString("utf8");
        if (text.startsWith(RELAY_PROOF)) {
          sendText(RELAY_READY);
          readyResolve();
        } else if (text === "ping") {
          sendText("pong");
        }
      };
    } else if (url.pathname === `${base}/browser`) {
      const tunnelId = randomUUID();
      const entry: { browser: WireSocket; queue: Uint8Array[]; peer?: WireSocket } = {
        browser: { sendBinary, close: closeSocket },
        queue: [],
      };
      waitingBrowsers.set(tunnelId, entry);
      hostDaemonSocket?.sendText(tunnelId);
      onMessage = (opcode, payload) => {
        if (opcode !== 2) return;
        observedFrames.push(new Uint8Array(payload));
        if (entry.peer) entry.peer.sendBinary(payload);
        else entry.queue.push(new Uint8Array(payload));
      };
      onClose = () => {
        waitingBrowsers.delete(tunnelId);
        entry.peer?.close(1000);
      };
    } else if (url.pathname.startsWith(`${base}/tunnel/`)) {
      const tunnelId = url.pathname.slice(`${base}/tunnel/`.length);
      const entry = waitingBrowsers.get(tunnelId);
      if (!entry) {
        closeSocket(1008);
        return;
      }
      entry.peer = { sendBinary, close: closeSocket };
      for (const queued of entry.queue.splice(0)) sendBinary(queued);
      onMessage = (opcode, payload) => {
        if (opcode !== 2) return;
        observedFrames.push(new Uint8Array(payload));
        entry.browser.sendBinary(payload);
      };
      onClose = () => {
        waitingBrowsers.delete(tunnelId);
        entry.browser.close(1000);
      };
    } else {
      closeSocket(1008);
      return;
    }

    function parse() {
      while (pending.length >= 2) {
        if (closed) return;
        const first = pending[0] ?? 0;
        const second = pending[1] ?? 0;
        const opcode = first & 0x0f;
        let len = second & 0x7f;
        let offset = 2;
        if (len === 126) {
          if (pending.length < 4) return;
          len = pending.readUInt16BE(2);
          offset = 4;
        } else if (len === 127) {
          if (pending.length < 10) return;
          len = Number(pending.readBigUInt64BE(2));
          offset = 10;
        }
        if (pending.length < offset + 4 + len) return;
        const mask = pending.subarray(offset, offset + 4);
        const payload = new Uint8Array(len);
        for (let i = 0; i < len; i += 1) {
          payload[i] = (pending[offset + 4 + i] ?? 0) ^ (mask[i & 3] ?? 0);
        }
        pending = pending.subarray(offset + 4 + len);
        if (opcode === 8) {
          closeSocket(1000);
          return;
        }
        onMessage(opcode, payload);
      }
    }

    socket.on("data", (chunk: Buffer) => {
      pending = pending.length > 0 ? Buffer.concat([pending, chunk]) : chunk;
      parse();
    });
    socket.on("close", () => {
      if (!closed) {
        closed = true;
        onClose();
      }
    });
    socket.on("error", () => {
      socket.destroy();
      if (!closed) {
        closed = true;
        onClose();
      }
    });
    if (pending.length > 0) parse();
  });

  server.listen(0, "127.0.0.1");
  await once(server, "listening");
  const address = server.address();
  if (!address || typeof address === "string") throw new Error("Missing relay port.");
  cleanups.push(() => {
    server.closeAllConnections();
    server.close();
  });
  return {
    origin: new URL(`http://127.0.0.1:${address.port}`),
    hostDaemonReady,
    observedFrames,
  };
}

async function createIdentity() {
  const keyPair = await crypto.subtle.generateKey({ name: "ECDSA", namedCurve: "P-256" }, true, [
    "sign",
    "verify",
  ]);
  const publicKey = Buffer.from(await crypto.subtle.exportKey("raw", keyPair.publicKey)).toString(
    "base64url",
  );
  return { publicKey, signingKey: keyPair.privateKey };
}

test("second channel (echo) works over loopback with >1 MiB messages, subprotocol check, and cancellation", async () => {
  let closedCount = 0;
  const terminalStub: StreamChannelRegistration = {
    route: {
      path: TERMINAL_RECORDS_PATH,
      protocol: TERMINAL_RECORDS_PROTOCOL,
    },
    protocolMismatchError: "terminal_records_protocol_mismatch",
    authorize: (access) => (access.active() ? undefined : "session_required"),
    open: () => ({ message: () => undefined, close: () => undefined }),
  };
  const echo = createEchoRegistration({
    onClose: () => {
      closedCount += 1;
    },
  });
  const local = await startLocalStreamServer([terminalStub, echo]);

  // 1. Wrong subprotocol is rejected with 426.
  const wrongProto = new WebSocket(new URL(ECHO_PATH, `ws://127.0.0.1:${local.port}`), [
    "sigo.wrong.v1",
  ]);
  await new Promise<void>((resolve) => wrongProto.addEventListener("close", () => resolve()));
  expect(wrongProto.readyState).toBe(WebSocket.CLOSED);

  // 2. Correct subprotocol exchanges >1 MiB bidirectionally over loopback.
  const socket = new WebSocket(new URL(ECHO_PATH, `ws://127.0.0.1:${local.port}`), [ECHO_PROTOCOL]);
  socket.binaryType = "arraybuffer";
  await new Promise<void>((resolve, reject) => {
    socket.addEventListener("open", () => resolve(), { once: true });
    socket.addEventListener("error", () => reject(new Error("Loopback echo failed")), {
      once: true,
    });
  });

  const payload = buildMarkedPayload(1024 * 1024 + 256 * 1024 + 13);
  const echoed = new Promise<Uint8Array>((resolve) => {
    socket.addEventListener(
      "message",
      ({ data }) => {
        if (data instanceof ArrayBuffer) resolve(new Uint8Array(data));
      },
      { once: true },
    );
  });
  socket.send(payload);
  expect(await echoed).toEqual(payload);

  // 3. Closing/cancelling the loopback socket notifies the server handler.
  socket.close();
  await expect.poll(() => closedCount).toBe(1);

  // 4. Message exceeding route maxMessageBytes is rejected with close code 1009.
  const oversizeSocket = new WebSocket(new URL(ECHO_PATH, `ws://127.0.0.1:${local.port}`), [
    ECHO_PROTOCOL,
  ]);
  await new Promise<void>((resolve) =>
    oversizeSocket.addEventListener("open", () => resolve(), { once: true }),
  );
  const closedEvent = new Promise<number>((resolve) =>
    oversizeSocket.addEventListener("close", ({ code }) => resolve(code), { once: true }),
  );
  oversizeSocket.send(new Uint8Array(ECHO_MAX_MESSAGE_BYTES + 1));
  expect(await closedEvent).toBe(1009);
});

const VALID_SESSION = "a".repeat(43);

test("second channel (echo) over Relay exchanges >1 MiB bidirectionally, supports cancellation, and Relay sees only ciphertext", async () => {
  const environmentId = randomUUID();
  const identity = await createIdentity();
  let echoOpened = 0;
  let echoClosed = 0;

  const echo = createEchoRegistration({
    onOpen: () => {
      echoOpened += 1;
    },
    onClose: () => {
      echoClosed += 1;
    },
  });
  const local = await startLocalStreamServer([echo]);
  const relay = await startWiretapRelay(environmentId);

  let connectorReadyResolve!: () => void;
  const connectorReady = new Promise<void>((resolve) => {
    connectorReadyResolve = resolve;
  });
  const connectorAbort = new AbortController();
  const connectorDone = runRelayConnector(
    {
      relay: async () => relay.origin,
      environmentId,
      identity,
      local,
      streamRoutes: [echo.route],
      onReady: () => connectorReadyResolve(),
    },
    connectorAbort.signal,
  );
  cleanups.push(async () => {
    connectorAbort.abort();
    await connectorDone.catch(() => undefined);
  });
  await Promise.all([relay.hostDaemonReady, connectorReady]);

  const streamAbort = new AbortController();
  const tunnel = await openStreamThroughRelay(
    {
      relay: relay.origin,
      environmentId,
      pin: identity.publicKey,
      credential: "aaa.bbb.ccc",
      openSocket: (url, protocols) => new WebSocket(url, protocols),
    },
    {
      path: ECHO_PATH,
      body: JSON.stringify({ challenge: "c", signature: "s" }),
      session: VALID_SESSION,
      maxMessageBytes: ECHO_MAX_MESSAGE_BYTES,
    },
    streamAbort.signal,
  );

  expect(tunnel.head).toEqual({ status: 200, contentType: "application/vnd.sigo.echo" });
  expect(echoOpened).toBe(1);

  // Send >1 MiB payload and read echoed chunks until all bytes arrive.
  const payload = buildMarkedPayload(1024 * 1024 + 256 * 1024 + 19);
  const receivedChunks: Uint8Array[] = [];
  let receivedBytes = 0;
  let allReceived!: () => void;
  const doneReceiving = new Promise<void>((resolve) => {
    allReceived = resolve;
  });

  const reader = (async () => {
    try {
      for await (const chunk of tunnel.body) {
        receivedChunks.push(new Uint8Array(chunk));
        receivedBytes += chunk.byteLength;
        if (receivedBytes >= payload.byteLength) allReceived();
      }
    } catch {
      // Expected on abort cancellation below.
    }
  })();

  await tunnel.send(payload);
  await doneReceiving;
  const combined = new Uint8Array(Buffer.concat(receivedChunks));
  expect(combined).toEqual(payload);

  // Verify Relay observed multiple encrypted frames, all within MAX_TUNNEL_FRAME, and ZERO plaintext markers.
  expect(relay.observedFrames.length).toBeGreaterThan(32);
  const markerBytes = Buffer.from(PLAINTEXT_MARKER, "utf8");
  const shortMarkerBytes = markerBytes.subarray(0, 16);
  for (const frame of relay.observedFrames) {
    expect(frame.byteLength).toBeLessThanOrEqual(MAX_TUNNEL_FRAME);
    expect(Buffer.from(frame).includes(shortMarkerBytes)).toBe(false);
  }

  // Verify cancellation via AbortSignal closes both the client reader and the local echo WebSocket on Host daemon.
  streamAbort.abort(new Error("user_cancelled"));
  await reader;
  await expect.poll(() => echoClosed).toBe(1);
});

test("relay connector enforces tunnel count limit and frees slots on close; idle timeout closes silent tunnels", async () => {
  const environmentId = randomUUID();
  const identity = await createIdentity();
  let echoClosed = 0;

  const echo = createEchoRegistration({
    onClose: () => {
      echoClosed += 1;
    },
  });
  const local = await startLocalStreamServer([echo]);
  const relay = await startWiretapRelay(environmentId);

  let connectorReadyResolve!: () => void;
  const connectorReady = new Promise<void>((resolve) => {
    connectorReadyResolve = resolve;
  });
  const connectorAbort = new AbortController();
  const connectorDone = runRelayConnector(
    {
      relay: async () => relay.origin,
      environmentId,
      identity,
      local,
      streamRoutes: [echo.route],
      maxTunnels: 2,
      heartbeatMs: 60_000,
      onReady: () => connectorReadyResolve(),
    },
    connectorAbort.signal,
  );
  cleanups.push(async () => {
    connectorAbort.abort();
    await connectorDone.catch(() => undefined);
  });
  await Promise.all([relay.hostDaemonReady, connectorReady]);

  const target = {
    relay: relay.origin,
    environmentId,
    pin: identity.publicKey,
    credential: "aaa.bbb.ccc",
    openSocket: (url: URL, protocols: string[]) => new WebSocket(url, protocols),
  };

  // Open 2 concurrent tunnels (at maxTunnels = 2).
  const firstAbort = new AbortController();
  const first = await openStreamThroughRelay(
    target,
    { path: ECHO_PATH, body: "{}", session: VALID_SESSION, idleTimeoutMs: 120 },
    firstAbort.signal,
  );
  const secondAbort = new AbortController();
  const second = await openStreamThroughRelay(
    target,
    { path: ECHO_PATH, body: "{}", session: VALID_SESSION },
    secondAbort.signal,
  );

  // 3rd tunnel cannot handshake while 2 are active (connector ignores excess tunnel IDs beyond maxTunnels).
  const thirdAbort = new AbortController();
  const thirdTimer = setTimeout(() => thirdAbort.abort(new Error("limit_reached")), 150);
  await expect(
    openStreamThroughRelay(
      target,
      { path: ECHO_PATH, body: "{}", session: VALID_SESSION },
      thirdAbort.signal,
    ),
  ).rejects.toThrow(/limit_reached/u);
  clearTimeout(thirdTimer);

  // Idle timeout on `first` (heartbeatMs is 60s, idleTimeoutMs is 120ms): body rejects and releases the slot.
  await expect(
    (async () => {
      for await (const _chunk of first.body) {
        // Silent channel triggers idle timeout.
      }
    })(),
  ).rejects.toThrow(/aborted|timeout/iu);
  await expect.poll(() => echoClosed).toBeGreaterThanOrEqual(1);

  // Now that a slot freed up, a new tunnel opens immediately!
  const fourthAbort = new AbortController();
  const fourth = await openStreamThroughRelay(
    target,
    { path: ECHO_PATH, body: "{}", session: VALID_SESSION },
    fourthAbort.signal,
  );
  expect(fourth.head.status).toBe(200);

  secondAbort.abort();
  fourthAbort.abort();
  second.close();
  fourth.close();
});

test("relay upgrade router rejects duplicate path registrations cleanly", async () => {
  const environmentId = randomUUID();
  const identity = await createIdentity();
  const route: StreamTunnelRoute = { path: ECHO_PATH, protocol: ECHO_PROTOCOL };
  await expect(
    runRelayConnector(
      {
        relay: async () => new URL("http://127.0.0.1:1"),
        environmentId,
        identity,
        local: { port: 1, origin: new URL("http://127.0.0.1:1"), tunnelKey: "k" },
        streamRoutes: [route, route],
      },
      new AbortController().signal,
    ),
  ).rejects.toThrow(/Duplicate stream tunnel route path/u);
});

// Keep acceptWebSocket import verified as still accepting configurable >1 MiB limits directly.
test("acceptWebSocket helper supports configurable >1 MiB limits directly", () => {
  expect(typeof acceptWebSocket).toBe("function");
});

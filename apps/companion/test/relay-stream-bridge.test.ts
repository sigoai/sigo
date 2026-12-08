import { once } from "node:events";
import { createServer, type IncomingMessage, type Server } from "node:http";
import type { Duplex } from "node:stream";

import { bridgeStreamTunnel } from "@sigo/environment/server";
import {
  MAX_DOWNSTREAM_STREAM_PIECE,
  responseFrame,
  splitStreamMessage,
  StreamMessageAssembler,
  type StreamTunnelRoute,
} from "@sigo/relay/contract";
import { afterEach, expect, test } from "vitest";

import { acceptWebSocket, refuseUpgrade } from "../src/websocket-server.ts";

// Bridge between Relay tunnel and any registered local binary WebSocket channel (SIGO-419):
// 1. Downstream listener attaches before handshake completes so first frames sent on open are queued behind 200 headers.
// 2. Route controls path, subprotocol, content-type, unavailable error code, upstream message limit, and downstream backpressure limit.
// 3. Aborting signal or exceeding limits closes the local WebSocket cleanly.

const decoder = new TextDecoder();

let server: Server | undefined;

afterEach(() => {
  server?.closeAllConnections();
  server?.close();
  server = undefined;
});

function filled(length: number): Uint8Array<ArrayBuffer> {
  const bytes = new Uint8Array(length);
  for (let index = 0; index < length; index += 1) bytes[index] = index % 251;
  return bytes;
}

async function startLocalSocket(
  onUpgrade: (request: IncomingMessage, socket: Duplex, head: Buffer) => void,
) {
  server = createServer();
  server.on("upgrade", onUpgrade);
  server.listen(0, "127.0.0.1");
  await once(server, "listening");
  const address = server.address();
  if (!address || typeof address === "string") throw new Error("Missing listener address.");
  return address.port;
}

test("early server frame sent on open is never dropped and flushes after 200 headers", async () => {
  const hello = Uint8Array.of(1, 2, 3, 4);
  const route: StreamTunnelRoute = {
    path: "/api/test/channel",
    protocol: "sigo.test.v1",
    contentType: "application/vnd.sigo.test",
  };
  let seenPath: string | undefined;
  let seenProtocol: string | undefined;
  const port = await startLocalSocket((request, socket, head) => {
    seenPath = new URL(request.url ?? "/", "http://127.0.0.1").pathname;
    seenProtocol = request.headers["sec-websocket-protocol"];
    const connection = acceptWebSocket(request, socket, head, route.protocol, 1024, () => ({
      message: () => undefined,
      close: () => undefined,
    }));
    connection.send(hello);
    setTimeout(() => connection.close(1000, "done"), 100);
  });

  const frames: { kind: number; content: number[] }[] = [];
  await bridgeStreamTunnel({
    route,
    local: { port, origin: new URL(`http://127.0.0.1:${port}`), tunnelKey: "tunnel" },
    proof: "",
    cookie: undefined,
    signal: new AbortController().signal,
    async send(kind, content) {
      // Simulate slow header encryption so hello arrives before 200 headers finish sending.
      if (kind === responseFrame.headers) await new Promise((resolve) => setTimeout(resolve, 30));
      frames.push({ kind, content: [...(content ?? [])] });
    },
    followUps: (async function* () {
      // No upstream frames.
    })(),
  });

  expect(seenPath).toBe(route.path);
  expect(seenProtocol).toBe(route.protocol);
  expect(frames.map(({ kind }) => kind)).toEqual([
    responseFrame.headers,
    responseFrame.data,
    responseFrame.end,
  ]);
  expect(JSON.parse(decoder.decode(Uint8Array.from(frames[0]?.content ?? [])))).toEqual({
    status: 200,
    contentType: route.contentType,
  });
  expect(frames[1]?.content).toEqual([...hello]);
});

test("returns 502 with route unavailableError when local upgrade is refused", async () => {
  const route: StreamTunnelRoute = {
    path: "/api/test/refused",
    protocol: "sigo.test.v1",
    unavailableError: "channel_unavailable",
  };
  const port = await startLocalSocket((_request, socket) => {
    refuseUpgrade(socket, 403, "invalid_proof");
  });

  const frames: { kind: number; content: Uint8Array }[] = [];
  await bridgeStreamTunnel({
    route,
    local: { port, origin: new URL(`http://127.0.0.1:${port}`), tunnelKey: "tunnel" },
    proof: "{}",
    cookie: undefined,
    signal: new AbortController().signal,
    async send(kind, content) {
      frames.push({ kind, content: content ?? new Uint8Array() });
    },
    followUps: (async function* () {
      // No upstream frames.
    })(),
  });

  expect(frames.map(({ kind }) => kind)).toEqual([
    responseFrame.headers,
    responseFrame.data,
    responseFrame.end,
  ]);
  expect(JSON.parse(decoder.decode(frames[0]?.content))).toEqual({
    status: 502,
    contentType: "application/json",
  });
  expect(JSON.parse(decoder.decode(frames[1]?.content))).toEqual({
    error: "channel_unavailable",
  });
});

test("reassembles >1 MiB upstream messages per route maxMessageBytes and closes on oversize", async () => {
  const maxMessageBytes = 2 * 1024 * 1024;
  const route: StreamTunnelRoute = {
    path: "/api/test/echo",
    protocol: "sigo.echo.v1",
    maxMessageBytes,
  };
  const received: Uint8Array[] = [];
  let serverClosed = false;
  const port = await startLocalSocket((request, socket, head) => {
    acceptWebSocket(request, socket, head, route.protocol, maxMessageBytes, (ws) => ({
      message: (data) => {
        received.push(new Uint8Array(data));
        ws.send(data);
      },
      close: () => {
        serverClosed = true;
      },
    }));
  });

  const payload = filled(1024 * 1024 + 80 * 1024 + 5);
  const oversized = filled(maxMessageBytes + 16);
  const validPieces = splitStreamMessage(payload, maxMessageBytes);
  const oversizedPieces = splitStreamMessage(oversized, maxMessageBytes + 1024);

  const downstream: Uint8Array[] = [];
  let downstreamBytes = 0;
  let sendOversized!: () => void;
  const echoReceived = new Promise<void>((resolve) => {
    sendOversized = resolve;
  });
  const controller = new AbortController();
  const bridging = bridgeStreamTunnel({
    route,
    local: { port, origin: new URL(`http://127.0.0.1:${port}`), tunnelKey: "tunnel" },
    proof: "",
    cookie: undefined,
    signal: controller.signal,
    async send(kind, content) {
      if (kind === responseFrame.data && content) {
        downstream.push(content);
        downstreamBytes += content.byteLength;
      }
    },
    followUps: (async function* () {
      for (const piece of validPieces) yield piece;
      await echoReceived;
      if (controller.signal.aborted) return;
      for (const piece of oversizedPieces) yield piece;
    })(),
  });

  try {
    await expect.poll(() => downstreamBytes, { timeout: 5_000 }).toBe(payload.byteLength);
  } catch (error) {
    controller.abort();
    throw error;
  } finally {
    sendOversized();
    await bridging;
  }

  expect(serverClosed).toBe(true);
  expect(received).toHaveLength(1);
  expect(received[0]).toEqual(payload);
  const combined = Buffer.concat(downstream);
  expect(new Uint8Array(combined)).toEqual(payload);
});

test("closes local socket when pending downstream bytes exceed route backpressure limit", async () => {
  const route: StreamTunnelRoute = {
    path: "/api/test/backpressure",
    protocol: "sigo.test.v1",
    maxPendingDownstreamBytes: 1024,
  };
  let serverClosed = false;
  const port = await startLocalSocket((request, socket, head) => {
    const ws = acceptWebSocket(request, socket, head, route.protocol, 4096, () => ({
      message: () => undefined,
      close: () => {
        serverClosed = true;
      },
    }));
    // Burst more than maxPendingDownstreamBytes while downstream send is stalled.
    ws.send(filled(800));
    ws.send(filled(800));
  });

  let releaseSend!: () => void;
  const sendBlocked = new Promise<void>((resolve) => {
    releaseSend = resolve;
  });
  let sawData = false;

  const bridging = bridgeStreamTunnel({
    route,
    local: { port, origin: new URL(`http://127.0.0.1:${port}`), tunnelKey: "tunnel" },
    proof: "",
    cookie: undefined,
    signal: new AbortController().signal,
    async send(kind) {
      if (kind === responseFrame.data && !sawData) {
        sawData = true;
        await sendBlocked;
      }
    },
    followUps: (async function* () {
      // No upstream frames.
    })(),
  });

  await expect.poll(() => serverClosed).toBe(true);
  releaseSend();
  await bridging;
});

test("downstreamFraming='message' preserves >65,519 B WebSocket message boundaries across tunnel frames", async () => {
  const maxMessageBytes = 1024 * 1024;
  const route: StreamTunnelRoute = {
    path: "/api/test/framed-files",
    protocol: "sigo.files.v1",
    maxMessageBytes,
    downstreamFraming: "message",
  };
  const firstMessage = filled(70_000);
  const secondMessage = filled(140_000);
  const port = await startLocalSocket((request, socket, head) => {
    const ws = acceptWebSocket(request, socket, head, route.protocol, maxMessageBytes, () => ({
      message: () => undefined,
      close: () => undefined,
    }));
    ws.send(firstMessage);
    ws.send(secondMessage);
    setTimeout(() => ws.close(1000, "done"), 50);
  });

  const dataFrames: Uint8Array[] = [];
  await bridgeStreamTunnel({
    route,
    local: { port, origin: new URL(`http://127.0.0.1:${port}`), tunnelKey: "tunnel" },
    proof: "",
    cookie: undefined,
    signal: new AbortController().signal,
    async send(kind, content) {
      if (kind === responseFrame.data && content) dataFrames.push(content);
    },
    followUps: (async function* () {
      // No upstream frames.
    })(),
  });

  expect(dataFrames.length).toBeGreaterThanOrEqual(5);
  for (const frame of dataFrames) {
    // Each piece must fit inside MAX_RESPONSE_CHUNK (1 flag byte + MAX_DOWNSTREAM_STREAM_PIECE).
    expect(frame.byteLength).toBeLessThanOrEqual(MAX_DOWNSTREAM_STREAM_PIECE + 1);
  }
  const assembler = new StreamMessageAssembler(maxMessageBytes);
  const reassembled: Uint8Array[] = [];
  for (const frame of dataFrames) {
    const msg = assembler.push(frame);
    if (msg) reassembled.push(msg);
  }
  expect(assembler.hasPending).toBe(false);
  expect(reassembled).toHaveLength(2);
  expect(reassembled[0]).toEqual(firstMessage);
  expect(reassembled[1]).toEqual(secondMessage);
});

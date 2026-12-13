import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { once } from "node:events";
import { createServer, type Server } from "node:http";
import type { Duplex } from "node:stream";

import {
  encodeEnvironmentKey,
  joinBytes,
  MAX_RESPONSE_CHUNK,
  openHostDaemonChannel,
  TunnelSocket,
} from "@sigo/relay-tunnel";
import { openStreamThroughRelay } from "@sigo/relay/client";
import * as relayContract from "@sigo/relay/contract";
import {
  DEFAULT_MAX_STREAM_MESSAGE_BYTES,
  MAX_STREAM_PIECE,
  MAX_TUNNEL_FRAME,
  responseFrame,
  splitStreamMessage,
  StreamMessageAssembler,
  streamPiece,
} from "@sigo/relay/contract";
import { afterEach, test } from "vitest";

// Generic streaming tunnel framing & client transport (SIGO-419): outbound messages are split into continuation frames
// (first byte 0 = more, 1 = final piece) and reassembled on Host daemon without inspecting payload format.
// Each piece plus the leading flag byte and 16-byte AES-GCM tag fits inside one tunnel frame.

const encoder = new TextEncoder();
const decoder = new TextDecoder();

let activeServer: Server | undefined;

afterEach(() => {
  activeServer?.closeAllConnections();
  activeServer?.close();
  activeServer = undefined;
});

function filled(length: number): Uint8Array<ArrayBuffer> {
  const bytes = new Uint8Array(length);
  for (let index = 0; index < length; index += 1) bytes[index] = index % 251;
  return bytes;
}

/** Minimal RFC 6455 binary WebSocket peer for testing `openStreamThroughRelay` directly against real HPKE frames. */
async function startRelayPeer(
  onConnection: (peer: {
    sendBinary(data: Uint8Array): void;
    readBinary(): Promise<Uint8Array<ArrayBuffer>>;
    close(): void;
    closed: Promise<void>;
  }) => Promise<void>,
) {
  const generated = await crypto.subtle.generateKey({ name: "ECDSA", namedCurve: "P-256" }, true, [
    "sign",
    "verify",
  ]);
  if (!("publicKey" in generated && "privateKey" in generated))
    throw new Error("Expected ECDSA key pair.");
  const rawPublicKey = await crypto.subtle.exportKey("raw", generated.publicKey);
  if (!(rawPublicKey instanceof ArrayBuffer)) throw new Error("Expected raw public key bytes.");
  const pin = encodeEnvironmentKey(rawPublicKey);
  const environmentId = "00000000-0000-4000-8000-000000000419";
  const server = createServer();
  activeServer = server;
  server.on("upgrade", (request, socket: Duplex) => {
    const key = request.headers["sec-websocket-key"];
    assert.ok(typeof key === "string");
    const accept = createHash("sha1")
      .update(`${key}258EAFA5-E914-47DA-95CA-C5AB0DC85B11`)
      .digest("base64");
    const protocol = request.headers["sec-websocket-protocol"]?.split(",")[0]?.trim() ?? "sigo-v1";
    socket.write(
      "HTTP/1.1 101 Switching Protocols\r\nUpgrade: websocket\r\nConnection: Upgrade\r\n" +
        `Sec-WebSocket-Accept: ${accept}\r\nSec-WebSocket-Protocol: ${protocol}\r\n\r\n`,
    );

    let pending: Buffer = Buffer.alloc(0);
    const queue: Uint8Array<ArrayBuffer>[] = [];
    const waiters: ((frame: Uint8Array<ArrayBuffer> | Error) => void)[] = [];
    let ended = false;
    let resolveClosed!: () => void;
    const closed = new Promise<void>((resolve) => {
      resolveClosed = resolve;
    });

    function finish() {
      if (ended) return;
      ended = true;
      resolveClosed();
      while (waiters.length > 0) waiters.shift()?.(new Error("Peer closed"));
    }

    function sendFrame(opcode: number, payload: Uint8Array) {
      if (ended || socket.destroyed) return;
      const len = payload.byteLength;
      const header =
        len < 126 ? Buffer.alloc(2) : len < 0x10000 ? Buffer.alloc(4) : Buffer.alloc(10);
      header[0] = 0x80 | opcode;
      if (len < 126) header[1] = len;
      else if (len < 0x10000) {
        header[1] = 126;
        header.writeUInt16BE(len, 2);
      } else {
        header[1] = 127;
        header.writeBigUInt64BE(BigInt(len), 2);
      }
      socket.write(Buffer.concat([header, payload]));
    }

    function parse() {
      while (!ended && pending.length >= 2) {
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
          sendFrame(8, new Uint8Array());
          socket.end();
          finish();
          return;
        }
        if (opcode === 2) {
          const waiter = waiters.shift();
          if (waiter) waiter(payload);
          else queue.push(payload);
        }
      }
    }

    socket.on("data", (chunk: Buffer) => {
      pending = pending.length > 0 ? Buffer.concat([pending, chunk]) : chunk;
      parse();
    });
    socket.on("close", finish);
    socket.on("error", () => {
      socket.destroy();
      finish();
    });

    void onConnection({
      sendBinary: (data) => sendFrame(2, data),
      readBinary: () => {
        const next = queue.shift();
        if (next) return Promise.resolve(next);
        if (ended) return Promise.reject(new Error("Peer closed"));
        return new Promise<Uint8Array<ArrayBuffer>>((resolve, reject) => {
          waiters.push((result) => {
            if (result instanceof Error) reject(result);
            else resolve(result);
          });
        });
      },
      close: () => {
        sendFrame(8, new Uint8Array());
        socket.end();
        finish();
      },
      closed,
    }).catch(() => {
      socket.destroy();
      finish();
    });
  });

  server.listen(0, "127.0.0.1");
  await once(server, "listening");
  const address = server.address();
  assert.ok(address && typeof address !== "string");
  return {
    environmentId,
    pin,
    signingKey: generated.privateKey,
    target: {
      relay: new URL(`http://127.0.0.1:${address.port}`),
      environmentId,
      pin,
      credential: "aaa.bbb.ccc",
      openSocket: (url: URL, protocols: string[]) => new WebSocket(url.href, protocols),
    },
  };
}

test("each stream piece plus flag byte and 16-byte tag fits exactly in one tunnel frame", () => {
  assert.equal(MAX_STREAM_PIECE + 1 + 16, MAX_TUNNEL_FRAME);
});

test("small, multi-piece, and >1 MiB messages split and reassemble byte-for-byte", () => {
  const small = filled(10);
  const pieces = splitStreamMessage(small);
  assert.equal(pieces.length, 1);
  assert.equal(pieces[0]?.[0], streamPiece.last);
  assert.deepEqual(new StreamMessageAssembler().push(pieces[0] ?? new Uint8Array()), small);

  const medium = filled(64 * 1024 + 20);
  const mediumPieces = splitStreamMessage(medium);
  assert.deepEqual(
    mediumPieces.map((piece) => [piece[0], piece.byteLength - 1]),
    [
      [streamPiece.more, MAX_STREAM_PIECE],
      [streamPiece.last, medium.byteLength - MAX_STREAM_PIECE],
    ],
  );
  const assembler = new StreamMessageAssembler();
  assert.equal(assembler.push(mediumPieces[0] ?? new Uint8Array()), undefined);
  assert.deepEqual(assembler.push(mediumPieces[1] ?? new Uint8Array()), medium);
  // After assembling one message, state resets for the next message.
  assert.deepEqual(assembler.push(Uint8Array.of(streamPiece.last, 7)), Uint8Array.of(7));

  // Route-configured limit > 1 MiB supports bidirectional large messages without changing frame size.
  const twoMiB = 2 * 1024 * 1024;
  const overOneMiB = filled(1024 * 1024 + 128 * 1024 + 17);
  const largePieces = splitStreamMessage(overOneMiB, twoMiB);
  assert.ok(largePieces.length > 16);
  for (const piece of largePieces) assert.ok(piece.byteLength <= MAX_STREAM_PIECE + 1);
  const largeAssembler = new StreamMessageAssembler(twoMiB);
  let reassembled: Uint8Array<ArrayBuffer> | undefined;
  for (const piece of largePieces) {
    assert.equal(reassembled, undefined);
    reassembled = largeAssembler.push(piece);
  }
  assert.deepEqual(reassembled, overOneMiB);
});

test("rejects invalid flag bytes, empty pieces, invalid limits, and oversized messages", () => {
  assert.throws(() => new StreamMessageAssembler().push(Uint8Array.of(2, 1)));
  assert.throws(() => new StreamMessageAssembler().push(Uint8Array.of(1)));
  assert.throws(() => new StreamMessageAssembler().push(new Uint8Array()));
  assert.throws(() => splitStreamMessage(new Uint8Array(DEFAULT_MAX_STREAM_MESSAGE_BYTES + 1)));
  assert.throws(() => splitStreamMessage(filled(129), 128), /too large/u);
  assert.throws(() => splitStreamMessage(filled(1), 0), RangeError);
  assert.throws(() => new StreamMessageAssembler(0), RangeError);

  const assembler = new StreamMessageAssembler();
  const piece = new Uint8Array(MAX_STREAM_PIECE + 1);
  assert.throws(() => {
    for (let index = 0; index < 20; index += 1) assembler.push(piece);
  }, /too large/u);

  const customAssembler = new StreamMessageAssembler(16);
  assert.equal(customAssembler.push(Uint8Array.of(streamPiece.more, ...filled(10))), undefined);
  assert.throws(
    () => customAssembler.push(Uint8Array.of(streamPiece.last, ...filled(7))),
    /too large/u,
  );
  assert.deepEqual(splitStreamMessage(new Uint8Array()), []);
});

test("relay contract exposes no terminal-records constants", () => {
  const exportedNames = Object.keys(relayContract);
  for (const name of exportedNames) {
    assert.equal(
      /RECORDS/i.test(name),
      false,
      `Unexpected terminal-records export in @sigo/relay/contract: ${name}`,
    );
  }
});

test("openStreamThroughRelay routes generic path, exchanges >1 MiB bidirectionally, and enforces maxMessageBytes", async () => {
  const maxMessageBytes = 2 * 1024 * 1024;
  let capturedRequest: unknown;
  const peer = await startRelayPeer(async (conn) => {
    const channel = await openHostDaemonChannel(peer.environmentId, peer.signingKey);
    conn.sendBinary(channel.greeting);
    const { request, encrypt, open } = await channel.accept(await conn.readBinary());
    capturedRequest = JSON.parse(decoder.decode(request));
    conn.sendBinary(
      await encrypt(
        joinBytes(
          Uint8Array.of(responseFrame.headers),
          encoder.encode(JSON.stringify({ status: 200, contentType: "application/octet-stream" })),
        ),
      ),
    );
    const assembler = new StreamMessageAssembler(maxMessageBytes);
    while (true) {
      let piece: Uint8Array<ArrayBuffer>;
      try {
        piece = await open(await conn.readBinary());
      } catch {
        break;
      }
      const message = assembler.push(piece);
      if (!message) continue;
      for (let offset = 0; offset < message.byteLength; offset += MAX_RESPONSE_CHUNK) {
        conn.sendBinary(
          await encrypt(
            joinBytes(
              Uint8Array.of(responseFrame.data),
              message.slice(offset, offset + MAX_RESPONSE_CHUNK),
            ),
          ),
        );
      }
      if (message.byteLength === 4) {
        conn.sendBinary(await encrypt(Uint8Array.of(responseFrame.end)));
        break;
      }
    }
  });

  const controller = new AbortController();
  const tunnel = await openStreamThroughRelay(
    peer.target,
    {
      path: "/api/test/echo",
      body: '{"proof":"demo"}',
      session: "sess-419",
      maxMessageBytes,
    },
    controller.signal,
  );
  assert.deepEqual(capturedRequest, {
    path: "/api/test/echo",
    body: '{"proof":"demo"}',
    session: "sess-419",
  });
  assert.equal(tunnel.head.status, 200);

  // Rejects oversized message without corrupting subsequent sends.
  await assert.rejects(() => tunnel.send(new Uint8Array(maxMessageBytes + 1)), /too large/u);

  const largePayload = filled(1024 * 1024 + 96 * 1024 + 3);
  const donePayload = Uint8Array.of(9, 8, 7, 6);
  const receivedChunks: Uint8Array[] = [];
  const reading = (async () => {
    for await (const chunk of tunnel.body) receivedChunks.push(chunk);
  })();
  await tunnel.send(largePayload);
  await tunnel.send(donePayload);
  await reading;

  const combined = new Uint8Array(receivedChunks.reduce((sum, c) => sum + c.byteLength, 0));
  let offset = 0;
  for (const chunk of receivedChunks) {
    combined.set(chunk, offset);
    offset += chunk.byteLength;
  }
  assert.deepEqual(combined.subarray(0, largePayload.byteLength), largePayload);
  assert.deepEqual(combined.subarray(largePayload.byteLength), donePayload);
});

test("openStreamThroughRelay enforces idle timeout while heartbeats keep the stream alive", async () => {
  const peer = await startRelayPeer(async (conn) => {
    const channel = await openHostDaemonChannel(peer.environmentId, peer.signingKey);
    conn.sendBinary(channel.greeting);
    const { request, encrypt } = await channel.accept(await conn.readBinary());
    const parsed = JSON.parse(decoder.decode(request)) as { body: string };
    conn.sendBinary(
      await encrypt(
        joinBytes(
          Uint8Array.of(responseFrame.headers),
          encoder.encode(JSON.stringify({ status: 200, contentType: "application/octet-stream" })),
        ),
      ),
    );
    if (parsed.body === "heartbeat") {
      for (let i = 0; i < 4; i += 1) {
        await new Promise((resolve) => setTimeout(resolve, 35));
        conn.sendBinary(await encrypt(Uint8Array.of(responseFrame.heartbeat)));
      }
      conn.sendBinary(
        await encrypt(joinBytes(Uint8Array.of(responseFrame.data), Uint8Array.of(42))),
      );
      conn.sendBinary(await encrypt(Uint8Array.of(responseFrame.end)));
    } else {
      // Go completely silent until the client closes on idle timeout.
      await conn.closed;
    }
  });

  // 1. Heartbeats prevent idle timeout even when total elapsed time exceeds idleTimeoutMs.
  const aliveController = new AbortController();
  const alive = await openStreamThroughRelay(
    peer.target,
    { path: "/api/test/echo", body: "heartbeat", session: null, idleTimeoutMs: 100 },
    aliveController.signal,
  );
  const aliveBytes: number[] = [];
  for await (const chunk of alive.body) aliveBytes.push(...chunk);
  assert.deepEqual(aliveBytes, [42]);

  // 2. Silence exceeding idleTimeoutMs rejects body iteration and closes the tunnel.
  const silentController = new AbortController();
  const silent = await openStreamThroughRelay(
    peer.target,
    { path: "/api/test/echo", body: "silent", session: null, idleTimeoutMs: 80 },
    silentController.signal,
  );
  await assert.rejects(async () => {
    for await (const _chunk of silent.body) {
      // Expect timeout before any data arrives.
    }
  });
});

test("openStreamThroughRelay closes promptly when cancelled via AbortSignal", async () => {
  let peerClosed!: Promise<void>;
  const peer = await startRelayPeer(async (conn) => {
    peerClosed = conn.closed;
    const channel = await openHostDaemonChannel(peer.environmentId, peer.signingKey);
    conn.sendBinary(channel.greeting);
    const { encrypt } = await channel.accept(await conn.readBinary());
    conn.sendBinary(
      await encrypt(
        joinBytes(
          Uint8Array.of(responseFrame.headers),
          encoder.encode(JSON.stringify({ status: 200, contentType: "application/octet-stream" })),
        ),
      ),
    );
    await conn.closed;
  });

  const controller = new AbortController();
  const tunnel = await openStreamThroughRelay(
    peer.target,
    { path: "/api/test/echo", body: "cancel", session: null },
    controller.signal,
  );
  const reading = (async () => {
    for await (const _chunk of tunnel.body) {
      // Wait for abort.
    }
  })();
  controller.abort(new Error("cancelled_by_caller"));
  await assert.rejects(reading, /cancelled_by_caller/u);
  await peerClosed;
  // Sanity check that TunnelSocket wasn't left unused in imports if needed.
  assert.equal(typeof TunnelSocket, "function");
});

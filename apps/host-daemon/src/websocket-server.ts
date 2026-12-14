import { createHash } from "node:crypto";
import type { IncomingMessage } from "node:http";
import type { Duplex } from "node:stream";

// Minimal WebSocket server (RFC 6455) on the local listener, dedicated to the terminal data channel:
// binary messages only, no extensions negotiated, client frames must be masked, and per-message size is capped.
// Text messages, unknown opcodes, reserved bits, and oversized messages close the connection without skipping.

const GUID = "258EAFA5-E914-47DA-95CA-C5AB0DC85B11";
const OPCODE = { continuation: 0, text: 1, binary: 2, close: 8, ping: 9, pong: 10 } as const;

const STATUS_TEXT = new Map([
  [400, "Bad Request"],
  [401, "Unauthorized"],
  [403, "Forbidden"],
  [404, "Not Found"],
  [405, "Method Not Allowed"],
  [426, "Upgrade Required"],
  [429, "Too Many Requests"],
  [503, "Service Unavailable"],
]);

/** HTTP error returned on handshake failure (JSON error code matching the HTTP API), then closes the socket. */
export function refuseUpgrade(socket: Duplex, status: number, error: string): void {
  const body = JSON.stringify({ error });
  socket.end(
    `HTTP/1.1 ${status} ${STATUS_TEXT.get(status) ?? "Error"}\r\n` +
      "Content-Type: application/json\r\nCache-Control: no-store\r\nConnection: close\r\n" +
      `Content-Length: ${Buffer.byteLength(body)}\r\n\r\n${body}`,
  );
}

/** Checks whether the request is a valid WebSocket upgrade; returns a refusal reason otherwise. */
export function upgradeRefusal(request: IncomingMessage): string | undefined {
  const key = request.headers["sec-websocket-key"];
  if (request.method !== "GET") return "method_not_allowed";
  if (request.headers.upgrade?.toLowerCase() !== "websocket") return "invalid_upgrade";
  if (request.headers["sec-websocket-version"] !== "13") return "invalid_upgrade";
  if (typeof key !== "string" || Buffer.from(key, "base64").length !== 16) return "invalid_upgrade";
  return undefined;
}

/** Subprotocols offered by the client in `Sec-WebSocket-Protocol`. */
export function offeredProtocols(request: IncomingMessage): string[] {
  const header = request.headers["sec-websocket-protocol"];
  return typeof header === "string" ? header.split(",").map((value) => value.trim()) : [];
}

export type BinarySendMode = "urgent" | "background" | "barrier";

export interface BinaryWebSocket {
  /** Enqueue a binary message; ignored if closed. Returns current writable buffered bytes for backpressure. */
  send(data: Uint8Array, mode?: BinarySendMode): number;
  /** Resolves when writable buffered bytes drop to 0 or the connection closes. */
  drained(): Promise<void>;
  /** Send a close frame and terminate the connection. */
  close(code: number, reason: string): void;
  readonly closed: boolean;
}

export interface WebSocketHandlers {
  message(data: Uint8Array): void;
  /** Connection ended (closed by either side, protocol error, or transport disconnect); invoked once. */
  close(): void;
}

/**
 * Completes the handshake and returns the connection. Callers validate the request with `upgradeRefusal`
 * and pick a subprotocol first; `maxMessageBytes` caps a single message (after reassembling fragments),
 * closing with 1009 if exceeded.
 */
export function acceptWebSocket(
  request: IncomingMessage,
  socket: Duplex,
  head: Buffer,
  protocol: string,
  maxMessageBytes: number,
  handlers: (connection: BinaryWebSocket) => WebSocketHandlers,
): BinaryWebSocket {
  const accept = createHash("sha1")
    .update(`${String(request.headers["sec-websocket-key"])}${GUID}`)
    .digest("base64");
  socket.write(
    "HTTP/1.1 101 Switching Protocols\r\nUpgrade: websocket\r\nConnection: Upgrade\r\n" +
      `Sec-WebSocket-Accept: ${accept}\r\nSec-WebSocket-Protocol: ${protocol}\r\n\r\n`,
  );
  let closed = false;
  let pending: Buffer = Buffer.alloc(0);
  let fragments: Buffer[] = [];
  let fragmentBytes = 0;
  const waiting = new Set<() => void>();

  function wake() {
    for (const resolve of waiting) resolve();
    waiting.clear();
  }

  const connection: BinaryWebSocket = {
    get closed() {
      return closed;
    },
    send(data) {
      if (closed) return 0;
      socket.write(frame(OPCODE.binary, data));
      return socket.writableLength;
    },
    drained() {
      if (closed || socket.writableLength === 0) return Promise.resolve();
      return new Promise((resolve) => waiting.add(resolve));
    },
    close(code, reason) {
      if (closed) return;
      const payload = Buffer.alloc(2 + Buffer.byteLength(reason));
      payload.writeUInt16BE(code);
      payload.write(reason, 2);
      socket.end(frame(OPCODE.close, payload));
      finish();
    },
  };
  let handler: WebSocketHandlers | undefined;

  function finish() {
    if (closed) return;
    closed = true;
    wake();
    handler?.close();
  }

  function fail(code: number, reason: string) {
    connection.close(code, reason);
  }

  /** Parse all complete frames in the buffer; incomplete trailing bytes wait for the next chunk. */
  function parse() {
    for (;;) {
      if (connection.closed || pending.length < 2) return;
      const first = pending[0] ?? 0;
      const second = pending[1] ?? 0;
      const fin = (first & 0x80) !== 0;
      const opcode = first & 0x0f;
      if ((first & 0x70) !== 0 || (second & 0x80) === 0) return fail(1002, "protocol_error");
      let length = second & 0x7f;
      let offset = 2;
      if (length === 126) {
        if (pending.length < 4) return;
        length = pending.readUInt16BE(2);
        offset = 4;
      } else if (length === 127) {
        if (pending.length < 10) return;
        const big = pending.readBigUInt64BE(2);
        if (big > BigInt(maxMessageBytes)) return fail(1009, "too_large");
        length = Number(big);
        offset = 10;
      }
      const control = opcode >= 8;
      if (control && (!fin || length > 125)) return fail(1002, "protocol_error");
      if (!control && fragmentBytes + length > maxMessageBytes) return fail(1009, "too_large");
      if (pending.length < offset + 4 + length) return;
      const mask = pending.subarray(offset, offset + 4);
      const payload = Buffer.from(pending.subarray(offset + 4, offset + 4 + length));
      for (let index = 0; index < payload.length; index++)
        payload[index] = (payload[index] ?? 0) ^ (mask[index & 3] ?? 0);
      pending = pending.subarray(offset + 4 + length);
      if (!handleFrame(fin, opcode, payload)) return;
    }
  }

  /** Handle a single frame; returns false if the connection ended as a result. */
  function handleFrame(fin: boolean, opcode: number, payload: Buffer): boolean {
    switch (opcode) {
      case OPCODE.ping:
        socket.write(frame(OPCODE.pong, payload));
        return true;
      case OPCODE.pong:
        return true;
      case OPCODE.close:
        connection.close(1000, "");
        return false;
      case OPCODE.binary:
      case OPCODE.continuation: {
        const starts = opcode === OPCODE.binary;
        if (starts === fragments.length > 0) {
          fail(1002, "protocol_error");
          return false;
        }
        fragments.push(payload);
        fragmentBytes += payload.length;
        if (!fin) return true;
        const message = fragments.length === 1 ? payload : Buffer.concat(fragments);
        fragments = [];
        fragmentBytes = 0;
        handler?.message(new Uint8Array(message.buffer, message.byteOffset, message.length));
        return !closed;
      }
      default:
        // Text messages and unknown opcodes: this channel accepts binary records only.
        fail(1003, "binary_only");
        return false;
    }
  }

  handler = handlers(connection);
  // Connection ended while handlers were being constructed (e.g. session already expired on open): finalize once.
  if (closed) handler.close();
  socket.on("data", (chunk: Buffer) => {
    pending = pending.length ? Buffer.concat([pending, chunk]) : chunk;
    parse();
  });
  socket.on("drain", wake);
  socket.on("end", () => {
    // A lost peer cannot send any more frames, even when the upgraded socket remains half-open.
    finish();
    socket.destroy();
  });
  socket.on("close", finish);
  socket.on("error", () => socket.destroy());
  if (head.length) socket.emit("data", head);
  return connection;
}

/** Server frames are unmasked. */
function frame(opcode: number, payload: Uint8Array): Buffer {
  const length = payload.length;
  const header =
    length < 126 ? Buffer.alloc(2) : length < 0x10000 ? Buffer.alloc(4) : Buffer.alloc(10);
  header[0] = 0x80 | opcode;
  if (length < 126) header[1] = length;
  else if (length < 0x10000) {
    header[1] = 126;
    header.writeUInt16BE(length, 2);
  } else {
    header[1] = 127;
    header.writeBigUInt64BE(BigInt(length), 2);
  }
  return Buffer.concat([header, payload]);
}

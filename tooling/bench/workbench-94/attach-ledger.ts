// Passive `terminal.attach` channel ledger for one Unix-socket connection to `herdr-core` (SIGO-531).
// Reads both directions of the hc wire protocol: a newline-terminated JSON `hello` exchange, then (when both sides agreed on
// `framed`) 9-byte framed messages (`channel u32le | kind u8 | length u32le`). Requests on channel 0 are JSON-RPC; an attach is open
// from the reply that allocates its channel until either side sends CLOSE on that channel. Connections that stay plain JSON lines
// (CLI probes, short-lived RPCs) never attach a multiplexed channel and are ignored.
import { z } from "zod";

const HEADER_BYTES = 9;
const CLOSE = 2;

export interface AttachChannel {
  readonly terminal: string;
  readonly observe: boolean;
}

const attachRequestSchema = z.object({
  id: z.number(),
  method: z.literal("terminal.attach"),
  params: z.looseObject({ terminal: z.string(), observe: z.boolean().optional() }),
});
const replySchema = z.object({
  id: z.number(),
  result: z.looseObject({ channel: z.number().int().positive() }).optional(),
});
const helloReplySchema = z.object({
  id: z.literal(1),
  result: z.looseObject({ framed: z.boolean().optional() }),
});

type Direction = "client" | "core";

class Reader {
  #buffer: Buffer = Buffer.alloc(0);
  framed = false;
  /** Waiting for the newline-terminated hello line. */
  handshake = true;

  push(
    chunk: Buffer,
    onLine: (line: Buffer) => void,
    onFrame: (channel: number, kind: number, data: Buffer) => void,
  ) {
    this.#buffer = this.#buffer.length > 0 ? Buffer.concat([this.#buffer, chunk]) : chunk;
    if (this.handshake) {
      const newline = this.#buffer.indexOf(10);
      if (newline < 0) return;
      const line = this.#buffer.subarray(0, newline);
      this.#buffer = this.#buffer.subarray(newline + 1);
      this.handshake = false;
      onLine(line);
    }
    if (!this.framed) {
      // Plain JSON lines: nothing attaches here; drop the bytes.
      this.#buffer = Buffer.alloc(0);
      return;
    }
    let offset = 0;
    while (this.#buffer.length - offset >= HEADER_BYTES) {
      const channel = this.#buffer.readUInt32LE(offset);
      const kind = this.#buffer.readUInt8(offset + 4);
      const length = this.#buffer.readUInt32LE(offset + 5);
      if (this.#buffer.length - offset < HEADER_BYTES + length) break;
      const start = offset + HEADER_BYTES;
      // Only channel 0 payloads (JSON-RPC) are inspected; terminal output is skipped without copying.
      onFrame(
        channel,
        kind,
        channel === 0 ? this.#buffer.subarray(start, start + length) : Buffer.alloc(0),
      );
      offset = start + length;
    }
    this.#buffer = this.#buffer.subarray(offset);
  }
}

/** Tracks open attach channels on one connection; feed it each direction's raw bytes in order. */
export class AttachLedger {
  readonly #client = new Reader();
  readonly #core = new Reader();
  readonly #pending = new Map<number, AttachChannel>();
  readonly #open = new Map<number, AttachChannel>();
  #requestedFramed = false;
  /** Attach channels ever opened on this connection. */
  opened = 0;

  feed(direction: Direction, chunk: Buffer): void {
    if (direction === "client") {
      this.#client.push(
        chunk,
        (line) => {
          this.#requestedFramed = line.includes('"framed":true');
        },
        (channel, kind, data) => this.#clientFrame(channel, kind, data),
      );
      return;
    }
    this.#core.push(
      chunk,
      (line) => {
        const hello = helloReplySchema.safeParse(safeJson(line));
        const framed = this.#requestedFramed && hello.success && hello.data.result.framed === true;
        this.#core.framed = framed;
        this.#client.framed = framed;
      },
      (channel, kind, data) => this.#coreFrame(channel, kind, data),
    );
  }

  /** Attach channels open right now. */
  channels(): AttachChannel[] {
    return [...this.#open.values()];
  }

  #clientFrame(channel: number, kind: number, data: Buffer) {
    if (channel > 0) {
      if (kind === CLOSE) this.#open.delete(channel);
      return;
    }
    const request = attachRequestSchema.safeParse(safeJson(data));
    if (request.success)
      this.#pending.set(request.data.id, {
        terminal: request.data.params.terminal,
        observe: request.data.params.observe ?? false,
      });
  }

  #coreFrame(channel: number, kind: number, data: Buffer) {
    if (channel > 0) {
      if (kind === CLOSE) this.#open.delete(channel);
      return;
    }
    const reply = replySchema.safeParse(safeJson(data));
    if (!reply.success) return;
    const attach = this.#pending.get(reply.data.id);
    if (!attach) return;
    this.#pending.delete(reply.data.id);
    if (!reply.data.result) return;
    this.#open.set(reply.data.result.channel, attach);
    this.opened += 1;
  }
}

function safeJson(bytes: Buffer): unknown {
  try {
    return JSON.parse(bytes.toString("utf8"));
  } catch {
    // Not JSON (or a split line): nothing to record.
    return undefined;
  }
}

export interface AttachSnapshot {
  /** Attach channels open across all connections. */
  readonly channels: number;
  readonly observe: number;
  readonly active: number;
  /** Distinct terminals with at least one open channel. */
  readonly terminals: number;
  /** Terminals holding more than one open channel (e.g. a Presize stream next to an observe stream). */
  readonly duplicated: number;
  /** Attach channels opened since the proxy started. */
  readonly opened: number;
}

export function summarizeAttach(ledgers: Iterable<AttachLedger>): AttachSnapshot {
  const perTerminal = new Map<string, number>();
  let observe = 0;
  let active = 0;
  let opened = 0;
  for (const ledger of ledgers) {
    opened += ledger.opened;
    for (const channel of ledger.channels()) {
      if (channel.observe) observe += 1;
      else active += 1;
      perTerminal.set(channel.terminal, (perTerminal.get(channel.terminal) ?? 0) + 1);
    }
  }
  return {
    channels: observe + active,
    observe,
    active,
    terminals: perTerminal.size,
    duplicated: [...perTerminal.values()].filter((count) => count > 1).length,
    opened,
  };
}

import { fromHex, toHex } from "@sigo/golden-vectors/io";

import { ascii, type Bytes } from "../../src/bytes.ts";
import { type Carrier, createMemoryCarrierPair } from "../../src/carrier.ts";
import type { StreamPriority } from "../../src/mux-frames.ts";
import type { Stream } from "../../src/mux-stream.ts";
import { openLocalSession, type Session } from "../../src/session.ts";

// Generator and interpreter for `secure-channel/mux.json`: scripted stream operations on two
// plaintext mux sessions (the Local owner variant; Noise carries the same frames encrypted).

export const MUX_VECTORS = "secure-channel/mux.json";

type Actor = "initiator" | "responder";

/** A message is either literal hex or `length` bytes of `index % 251`. */
export type MessageSpec = { hex: string } | { length: number; pattern: "index-mod-251" };

export type MuxStep =
  | {
      actor: Actor;
      op: "open";
      stream: number;
      priority: StreamPriority;
      compressible: boolean;
      metadata: string;
    }
  | { actor: Actor; op: "send" | "read"; stream: number; message: MessageSpec }
  | { actor: Actor; op: "read-end" | "close" | "reset"; stream: number };

export interface MuxScenario {
  name: string;
  description: string;
  steps: MuxStep[];
}

/** Frames up to this size are stored verbatim; larger DATA frames store length, head, and SHA-256. */
const INLINE_FRAME_BYTES = 1024;

export type WireFrame =
  | { frame: string; compressed?: true }
  | { length: number; head: string; sha256: string };

export function messageBytes(spec: MessageSpec): Bytes {
  return "hex" in spec
    ? fromHex(spec.hex)
    : Uint8Array.from({ length: spec.length }, (_, index) => index % 251);
}

const text = (value: string): MessageSpec => ({ hex: toHex(ascii(value)) });
const repeated = ascii("terminal output line with repeated content\n".repeat(96));

export const MUX_SCENARIOS: MuxScenario[] = [
  {
    name: "request-response",
    description:
      "A client API stream: OPEN with JSON metadata, one request message, half-close, response, half-close, and complete credits.",
    steps: [
      {
        actor: "initiator",
        op: "open",
        stream: 1,
        priority: "metadata",
        compressible: false,
        metadata: toHex(ascii('{"path":"/api/inbox"}')),
      },
      { actor: "initiator", op: "send", stream: 1, message: text("{}") },
      { actor: "initiator", op: "close", stream: 1 },
      { actor: "responder", op: "read", stream: 1, message: text("{}") },
      { actor: "responder", op: "read-end", stream: 1 },
      { actor: "responder", op: "send", stream: 1, message: text('{"status":200,"headers":{}}') },
      { actor: "responder", op: "close", stream: 1 },
      { actor: "initiator", op: "read", stream: 1, message: text('{"status":200,"headers":{}}') },
      { actor: "initiator", op: "read-end", stream: 1 },
    ],
  },
  {
    name: "chunked-with-partial-credit",
    description:
      "A 200,000-byte bulk message split at the 16 KiB scheduling quantum; the receiver grants partial credit at the threshold and the remainder on consumption.",
    steps: [
      {
        actor: "initiator",
        op: "open",
        stream: 1,
        priority: "bulk",
        compressible: false,
        metadata: "",
      },
      {
        actor: "initiator",
        op: "send",
        stream: 1,
        message: { length: 200_000, pattern: "index-mod-251" },
      },
      {
        actor: "responder",
        op: "read",
        stream: 1,
        message: { length: 200_000, pattern: "index-mod-251" },
      },
    ],
  },
  {
    name: "compressed-message",
    description:
      "A compressible stream sends a 4,128-byte message as raw DEFLATE. Compressed bytes are informative: implementations compare lengths and the inflated message.",
    steps: [
      {
        actor: "initiator",
        op: "open",
        stream: 1,
        priority: "bulk",
        compressible: true,
        metadata: "",
      },
      { actor: "initiator", op: "send", stream: 1, message: { hex: toHex(repeated) } },
      { actor: "responder", op: "read", stream: 1, message: { hex: toHex(repeated) } },
      { actor: "initiator", op: "send", stream: 1, message: text("short messages stay plain") },
      { actor: "responder", op: "read", stream: 1, message: text("short messages stay plain") },
    ],
  },
  {
    name: "reset-and-next-stream",
    description:
      "The responder resets an interactive terminal stream; the initiator then opens the next odd stream ID.",
    steps: [
      {
        actor: "initiator",
        op: "open",
        stream: 1,
        priority: "interactive-terminal",
        compressible: false,
        metadata: "",
      },
      { actor: "initiator", op: "send", stream: 1, message: text("ls\r") },
      { actor: "responder", op: "read", stream: 1, message: text("ls\r") },
      { actor: "responder", op: "reset", stream: 1 },
      {
        actor: "initiator",
        op: "open",
        stream: 3,
        priority: "control",
        compressible: false,
        metadata: "",
      },
      { actor: "initiator", op: "close", stream: 3 },
      { actor: "responder", op: "read-end", stream: 3 },
    ],
  },
  {
    name: "responder-opened-stream",
    description: "A server-initiated stream uses even IDs, as for early-data results.",
    steps: [
      {
        actor: "responder",
        op: "open",
        stream: 2,
        priority: "metadata",
        compressible: false,
        metadata: toHex(
          Uint8Array.of(0x0a, 0x2b, ...ascii("/sigo.terminals.v1.InboxService/StreamInbox")),
        ),
      },
      {
        actor: "responder",
        op: "send",
        stream: 2,
        message: text('{"status":200}\n{"kind":"snapshot"}\n'),
      },
      {
        actor: "initiator",
        op: "read",
        stream: 2,
        message: text('{"status":200}\n{"kind":"snapshot"}\n'),
      },
      { actor: "initiator", op: "close", stream: 2 },
      { actor: "responder", op: "close", stream: 2 },
      { actor: "responder", op: "read-end", stream: 2 },
      { actor: "initiator", op: "read-end", stream: 2 },
    ],
  },
];

async function wireFrame(bytes: Bytes): Promise<WireFrame> {
  const compressed = bytes[0] === 0x11 && ((bytes[5] ?? 0) & 0x04) !== 0;
  if (bytes.length <= INLINE_FRAME_BYTES)
    return { frame: toHex(bytes), ...(compressed && { compressed: true as const }) };
  return {
    length: bytes.length,
    head: toHex(bytes.subarray(0, 32)),
    sha256: toHex(new Uint8Array(await crypto.subtle.digest("SHA-256", bytes))),
  };
}

function tap(carrier: Carrier, frames: Bytes[]): Carrier {
  return {
    ...carrier,
    open: () => carrier.open(),
    writable: () => carrier.writable(),
    send: async (bytes) => {
      frames.push(bytes.slice());
      await carrier.send(bytes);
    },
    onMessage: (listener) => carrier.onMessage(listener),
    onClose: (listener) => carrier.onClose(listener),
    close: (reason) => carrier.close(reason),
  };
}

async function settle() {
  for (let turn = 0; turn < 20; turn++) await new Promise((resolve) => setTimeout(resolve, 0));
}

interface Side {
  session: Session;
  streams: Map<number, Stream>;
  readers: Map<number, AsyncIterator<Bytes>>;
}

function side(session: Session): Side {
  const value: Side = { session, streams: new Map(), readers: new Map() };
  session.onStream((stream) => value.streams.set(stream.id, stream));
  return value;
}

function streamOf(actor: Side, id: number): Stream {
  const stream = actor.streams.get(id);
  if (!stream) throw new Error(`Stream ${id} is not open.`);
  return stream;
}

function readerOf(actor: Side, id: number): AsyncIterator<Bytes> {
  const existing = actor.readers.get(id);
  if (existing) return existing;
  const reader = streamOf(actor, id).messages[Symbol.asyncIterator]();
  actor.readers.set(id, reader);
  return reader;
}

async function perform(actor: Side, step: MuxStep) {
  switch (step.op) {
    case "open": {
      const stream = actor.session.openStream({
        priority: step.priority,
        compressible: step.compressible,
        metadata: fromHex(step.metadata),
      });
      if (stream.id !== step.stream) throw new Error(`Opened stream ${stream.id}.`);
      actor.streams.set(stream.id, stream);
      return;
    }
    case "send":
      // Settled by the scenario; a later reset rejects the pending write.
      void streamOf(actor, step.stream)
        .send(messageBytes(step.message))
        .catch(() => {});
      return;
    case "read": {
      const result = await readerOf(actor, step.stream).next();
      if (result.done || toHex(result.value) !== toHex(messageBytes(step.message)))
        throw new Error(`Unexpected message on stream ${step.stream}.`);
      return;
    }
    case "read-end":
      if (!(await readerOf(actor, step.stream).next()).done)
        throw new Error(`Stream ${step.stream} did not end.`);
      return;
    case "close":
      streamOf(actor, step.stream).close();
      return;
    case "reset":
      streamOf(actor, step.stream).reset();
      return;
  }
}

/** Run the steps on two connected sessions and return the frames each side sent, in order. */
export async function runScenario(steps: readonly MuxStep[]): Promise<Record<Actor, WireFrame[]>> {
  const [client, host] = createMemoryCarrierPair();
  const wire: Record<Actor, Bytes[]> = { initiator: [], responder: [] };
  const [initiator, responder] = await Promise.all([
    openLocalSession(tap(client, wire.initiator), "initiator"),
    openLocalSession(tap(host, wire.responder), "responder"),
  ]);
  const sides = { initiator: side(initiator), responder: side(responder) };
  for (const step of steps) {
    await perform(sides[step.actor], step);
    await settle();
  }
  initiator.close();
  return {
    initiator: await Promise.all(wire.initiator.map(wireFrame)),
    responder: await Promise.all(wire.responder.map(wireFrame)),
  };
}

export async function muxScenarioVector(
  scenario: MuxScenario,
): Promise<MuxScenario & { wire: Record<Actor, WireFrame[]> }> {
  return { ...scenario, wire: await runScenario(scenario.steps) };
}

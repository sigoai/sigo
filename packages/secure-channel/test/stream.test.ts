import { expect, test } from "vitest";

import { deferred } from "../src/bytes.ts";
import {
  acceptResponder,
  createMemoryCarrierPair,
  openInitiator,
  openLocalSession,
  type Session,
  type Stream,
} from "../src/index.ts";
import { testIdentity } from "./identity.ts";

function nextStream(session: Session): Promise<Stream> {
  return new Promise((resolve) => session.onStream(resolve));
}

test("an open stream preserves message boundaries through directional key rotations", async () => {
  const { environmentKey, device, verifyDevice } = await testIdentity();
  const [client, host] = createMemoryCarrierPair({ maxFrameSize: 512 });
  let clientFrames = 0;
  const [initiator, responder] = await Promise.all([
    openInitiator(
      {
        ...client,
        send: async (bytes) => {
          clientFrames++;
          await client.send(bytes);
        },
      },
      { environmentKey, device, rekeyAfterFrames: 2 },
    ),
    acceptResponder(host, { environmentKey, verifyDevice }),
  ]);
  const opening = nextStream(responder);
  const sent = initiator.openStream({ priority: "bulk" });
  const received = await opening;
  const source = Uint8Array.from({ length: 2048 }, (_, index) => index % 251);
  const messages = received.messages[Symbol.asyncIterator]();
  await sent.send(source);
  expect(clientFrames).toBeGreaterThan(10);
  expect((await messages.next()).value).toEqual(source);
  await sent.send(Uint8Array.of(7));
  expect((await messages.next()).value).toEqual(Uint8Array.of(7));
  sent.close();
  expect((await messages.next()).done).toBe(true);
  initiator.close();
});

test("a blocked carrier forgets canceled openings before the next stream", async () => {
  const [client, host] = createMemoryCarrierPair();
  const gate = deferred<void>();
  let writableCalls = 0;
  const [initiator, responder] = await Promise.all([
    openLocalSession(
      {
        ...client,
        async writable() {
          writableCalls++;
          await gate.promise;
          await client.writable();
        },
      },
      "initiator",
    ),
    openLocalSession(host, "responder"),
  ]);
  try {
    for (let index = 0; index < 256; index++) {
      initiator.openStream({ priority: "bulk" }).reset();
    }
    const received = nextStream(responder);
    initiator.openStream({ priority: "metadata" });
    gate.resolve(undefined);
    expect((await received).options.priority).toBe("metadata");
    expect(writableCalls).toBe(1);
  } finally {
    gate.resolve(undefined);
    initiator.close();
    responder.close();
  }
});

test("bulk and background terminal output yield to interactive input and metadata", async () => {
  const [client, host] = createMemoryCarrierPair();
  const wire: number[] = [];
  let wait: Promise<void> | undefined;
  let resume!: () => void;
  let firstBulkFrame!: () => void;
  const firstBulk = new Promise<void>((resolve) => {
    firstBulkFrame = resolve;
  });
  const [initiator, responder] = await Promise.all([
    openLocalSession(
      {
        ...client,
        writable: async () => {
          await wait;
          await client.writable();
        },
        send: async (bytes) => {
          if (bytes[0] === 0x11) {
            const id = new DataView(bytes.buffer, bytes.byteOffset).getUint32(1);
            wire.push(id);
            if (wire.length === 1) {
              wait = new Promise<void>((resolve) => {
                resume = resolve;
              });
              firstBulkFrame();
            }
          }
          await client.send(bytes);
        },
      },
      "initiator",
    ),
    openLocalSession(host, "responder"),
  ]);
  const remote = new Map<number, Stream>();
  responder.onStream((stream) => remote.set(stream.id, stream));
  const bulk = initiator.openStream({ priority: "bulk" });
  const interactive = initiator.openStream({ priority: "interactive-terminal" });
  const background = initiator.openStream({ priority: "interactive-terminal" });
  const metadata = initiator.openStream({ priority: "metadata" });
  const payload = new Uint8Array(50 * 1024 * 1024);
  payload[0] = 1;
  payload[payload.length - 1] = 2;
  const sending = bulk.send(payload);
  await firstBulk;
  const small = interactive.send(Uint8Array.of(19));
  const hidden = background.send(Uint8Array.of(21), true);
  const status = metadata.send(Uint8Array.of(22));
  resume();
  await Promise.all([small, hidden, status]);
  expect(wire.slice(0, 4)).toEqual([bulk.id, interactive.id, metadata.id, background.id]);
  const interactiveMessages = remote.get(interactive.id)!.messages[Symbol.asyncIterator]();
  expect((await interactiveMessages.next()).value).toEqual(Uint8Array.of(19));
  const bulkMessages = remote.get(bulk.id)!.messages[Symbol.asyncIterator]();
  const message = (await bulkMessages.next()).value as Uint8Array;
  expect(message.length).toBe(payload.length);
  expect(message[0]).toBe(1);
  expect(message.at(-1)).toBe(2);
  await sending;
  initiator.close();
}, 15_000);

test("credit gates the next message until the peer consumes the previous message", async () => {
  const [client, host] = createMemoryCarrierPair();
  const [initiator, responder] = await Promise.all([
    openLocalSession(client, "initiator"),
    openLocalSession(host, "responder"),
  ]);
  const opening = nextStream(responder);
  const sent = initiator.openStream({ priority: "metadata" });
  const received = await opening;
  const messages = received.messages[Symbol.asyncIterator]();
  await sent.send(Uint8Array.of(11));
  let complete = false;
  const second = sent.send(Uint8Array.of(12)).then(() => {
    complete = true;
  });
  await new Promise((resolve) => setTimeout(resolve, 0));
  expect(complete).toBe(false);
  expect((await messages.next()).value).toEqual(Uint8Array.of(11));
  await second;
  expect((await messages.next()).value).toEqual(Uint8Array.of(12));
  initiator.close();
});

test("compression is explicit and both terminal priorities forbid it", async () => {
  const [client, host] = createMemoryCarrierPair();
  const flags: number[] = [];
  const [initiator, responder] = await Promise.all([
    openLocalSession(
      {
        ...client,
        send: async (bytes) => {
          if (bytes[0] === 0x11) flags.push(bytes[5]!);
          await client.send(bytes);
        },
      },
      "initiator",
    ),
    openLocalSession(host, "responder"),
  ]);
  expect(() =>
    initiator.openStream({ priority: "interactive-terminal", compressible: true }),
  ).toThrow("Invalid stream options.");
  expect(() =>
    initiator.openStream({ priority: "background-terminal", compressible: true }),
  ).toThrow("Invalid stream options.");
  const incoming: Stream[] = [];
  responder.onStream((stream) => incoming.push(stream));
  const terminal = initiator.openStream({ priority: "interactive-terminal" });
  const allowed = initiator.openStream({ priority: "bulk", compressible: true });
  const message = new Uint8Array(2048).fill(37);
  await terminal.send(message);
  await allowed.send(message);
  expect(flags).toEqual([0b011, 0b111]);
  for (const stream of incoming) {
    expect((await stream.messages[Symbol.asyncIterator]().next()).value).toEqual(message);
  }
  initiator.close();
});

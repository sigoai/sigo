import { MessageChannel as NodeMessageChannel } from "node:worker_threads";

import {
  MAX_TERMINAL_RECORDS_MESSAGE_BYTES,
  RECORD_PORT_ACK_BYTES,
  TERMINAL_RECORDS_PATH,
} from "@sigo/terminals/contract";
import { expect, test } from "vitest";

import { openPortLink, openRelayLink } from "./record-link.ts";

// Port transport for the data channel worker (SIGO-289): when Desktop hosts Companion, records arrive straight at the worker over MessagePort.
// The other side (Companion) is observed via a real MessageChannel peer: worker acks after processing downstream bytes, and closing the port notifies both ends.

function nextMessage(port: MessagePort) {
  return new Promise<unknown>((resolve) =>
    port.addEventListener("message", (event) => resolve(event.data), { once: true }),
  );
}

/** Send a message from the Companion side (MessagePort.postMessage has no targetOrigin). */
function deliver(port: MessagePort, data: unknown) {
  port.postMessage(data);
}

function setup() {
  // jsdom lacks MessageChannel: use Node's (same EventTarget interface; closing one end delivers close to the other).
  const channel = new NodeMessageChannel();
  const companion = channel.port1 as unknown as MessagePort;
  const worker = channel.port2 as unknown as MessagePort;
  companion.start();
  const received: Uint8Array[] = [];
  let closes = 0;
  let opens = 0;
  const link = openPortLink(worker, {
    open: () => void opens++,
    message: (bytes) => void received.push(bytes),
    close: () => void closes++,
  });
  return { companion, link, received, opens: () => opens, closes: () => closes };
}

test("端口接上后（调用方拿到传输之后）就算打开；上行字节原样发给 Companion", async () => {
  const { companion, link, opens } = setup();
  expect(opens()).toBe(0);
  await Promise.resolve();
  expect(opens()).toBe(1);
  const arriving = nextMessage(companion);
  link.send(new Uint8Array([1, 2, 3]));
  expect(Array.from((await arriving) as Uint8Array)).toEqual([1, 2, 3]);
  companion.close();
});

test("下行字节交给 worker，处理完回确认；多条消息合并确认，总数等于收到的字节", async () => {
  const { companion, received } = setup();
  const acks: number[] = [];
  companion.addEventListener("message", (event) => {
    const data: unknown = event.data;
    if (typeof data === "object" && data && "ack" in data && typeof data.ack === "number")
      acks.push(data.ack);
  });
  deliver(companion, new Uint8Array(10));
  deliver(companion, new Uint8Array(RECORD_PORT_ACK_BYTES));
  deliver(companion, new Uint8Array(5));
  await expect
    .poll(() => acks.reduce((total, ack) => total + ack, 0))
    .toBe(10 + RECORD_PORT_ACK_BYTES + 5);
  expect(received.map((bytes) => bytes.byteLength)).toEqual([10, RECORD_PORT_ACK_BYTES, 5]);
  companion.close();
});

test("Companion 关掉端口：worker 收到一次 close", async () => {
  const { companion, closes } = setup();
  companion.close();
  await expect.poll(closes).toBe(1);
});

test("worker 自己关：只回一次 close，之后不再发", async () => {
  const { link, closes } = setup();
  link.close();
  link.close();
  expect(closes()).toBe(1);
  expect(() => link.send(new Uint8Array([1]))).not.toThrow();
});

test("不是字节的下行消息：按协议错误关闭", async () => {
  const { companion, received, closes } = setup();
  deliver(companion, "hello");
  await expect.poll(closes).toBe(1);
  expect(received).toEqual([]);
});

// ---- Remote environment via Relay (SIGO-293) ----

const relayOffer = {
  relay: "https://relay.service.test/",
  environmentId: "env-1",
  pin: "pin",
  credential: "a.b.c",
  session: null,
  proof: '{"challenge":"c"}',
};

function fakeTunnel(status: number, chunks: Uint8Array<ArrayBuffer>[]) {
  const sent: Uint8Array[] = [];
  let closed = 0;
  let target: URL | undefined;
  let requested:
    | {
        path: string;
        body: string;
        session: string | null;
        maxMessageBytes?: number;
        idleTimeoutMs?: number;
      }
    | undefined;
  let release: () => void = () => undefined;
  const finished = new Promise<void>((resolve) => {
    release = resolve;
  });
  const open = (async (tunnelTarget, request) => {
    requested = request;
    target = tunnelTarget.relay;
    return {
      head: { status, contentType: "application/vnd.sigo.terminal-records" },
      body: (async function* () {
        yield* chunks;
        await finished;
      })(),
      send: async (message: Uint8Array) => void sent.push(message),
      close: () => void closed++,
    };
  }) satisfies Parameters<typeof openRelayLink>[2];
  return {
    open,
    sent,
    finish: release,
    closes: () => closed,
    requested: () => requested,
    target: () => target,
  };
}

test("中继隧道：响应头 200 才算打开，下行分块原样交出，上行整条交给隧道", async () => {
  const tunnel = fakeTunnel(200, [Uint8Array.of(1, 2), Uint8Array.of(3)]);
  const received: number[][] = [];
  let opens = 0;
  let closes = 0;
  const link = openRelayLink(
    relayOffer,
    {
      open: () => void opens++,
      message: (bytes) => void received.push([...bytes]),
      close: () => void closes++,
    },
    tunnel.open,
  );
  await expect.poll(() => received.length).toBe(2);
  expect(opens).toBe(1);
  expect(tunnel.requested()).toEqual({
    path: TERMINAL_RECORDS_PATH,
    body: relayOffer.proof,
    session: null,
    maxMessageBytes: MAX_TERMINAL_RECORDS_MESSAGE_BYTES,
  });
  expect(tunnel.target()?.href).toBe("https://relay.service.test/");
  link.send(Uint8Array.of(9));
  expect(tunnel.sent).toEqual([Uint8Array.of(9)]);
  tunnel.finish();
  await expect.poll(() => closes).toBe(1);
  expect(received).toEqual([[1, 2], [3]]);
});

test("中继隧道：Companion 接不上本机数据通道（非 200）时不打开，直接关闭一次", async () => {
  const tunnel = fakeTunnel(502, []);
  let opens = 0;
  let closes = 0;
  openRelayLink(
    relayOffer,
    { open: () => void opens++, message: () => undefined, close: () => void closes++ },
    tunnel.open,
  );
  await expect.poll(() => closes).toBe(1);
  expect(opens).toBe(0);
  expect(tunnel.closes()).toBe(1);
});

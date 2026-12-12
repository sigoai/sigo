import { MessageChannel as NodeMessageChannel } from "node:worker_threads";

import {
  MAX_TERMINAL_RECORDS_MESSAGE_BYTES,
  RECORD_PORT_ACK_BYTES,
  TERMINAL_RECORDS_PATH,
} from "@sigo/terminals/contract";
import { expect, test } from "vitest";

import { openPortLink, openRelayLink, openSocketLink } from "./record-link.ts";

// Port transport for the data channel worker (SIGO-289): when Desktop hosts Host daemon, records arrive straight at the worker over MessagePort.
// The other side (Host daemon) is observed via a real MessageChannel peer: worker acks after processing downstream bytes, and closing the port notifies both ends.

function nextMessage(port: MessagePort) {
  return new Promise<unknown>((resolve) =>
    port.addEventListener("message", (event) => resolve(event.data), { once: true }),
  );
}

/** Send a message from the Host daemon side (MessagePort.postMessage has no targetOrigin). */
function deliver(port: MessagePort, data: unknown) {
  port.postMessage(data);
}

function setup() {
  // jsdom lacks MessageChannel: use Node's (same EventTarget interface; closing one end delivers close to the other).
  const channel = new NodeMessageChannel();
  const hostDaemon = channel.port1 as unknown as MessagePort;
  const worker = channel.port2 as unknown as MessagePort;
  hostDaemon.start();
  const received: Uint8Array[] = [];
  let closes = 0;
  let opens = 0;
  const link = openPortLink(worker, {
    open: () => void opens++,
    message: (bytes) => void received.push(bytes),
    close: () => void closes++,
  });
  return { hostDaemon, link, received, opens: () => opens, closes: () => closes };
}

test("opens after the port connects and forwards input bytes unchanged", async () => {
  const { hostDaemon, link, opens } = setup();
  expect(opens()).toBe(0);
  await Promise.resolve();
  expect(opens()).toBe(1);
  const arriving = nextMessage(hostDaemon);
  link.send(new Uint8Array([1, 2, 3]));
  expect(Array.from((await arriving) as Uint8Array)).toEqual([1, 2, 3]);
  hostDaemon.close();
});

test("下行字节交给 worker，处理完回确认；多条消息合并确认，总数等于收到的字节", async () => {
  const { hostDaemon, received } = setup();
  const acks: number[] = [];
  hostDaemon.addEventListener("message", (event) => {
    const data: unknown = event.data;
    if (typeof data === "object" && data && "ack" in data && typeof data.ack === "number")
      acks.push(data.ack);
  });
  deliver(hostDaemon, new Uint8Array(10));
  deliver(hostDaemon, new Uint8Array(RECORD_PORT_ACK_BYTES));
  deliver(hostDaemon, new Uint8Array(5));
  await expect
    .poll(() => acks.reduce((total, ack) => total + ack, 0))
    .toBe(10 + RECORD_PORT_ACK_BYTES + 5);
  expect(received.map((bytes) => bytes.byteLength)).toEqual([10, RECORD_PORT_ACK_BYTES, 5]);
  hostDaemon.close();
});

test("Host daemon port closure notifies the worker once", async () => {
  const { hostDaemon, closes } = setup();
  hostDaemon.close();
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
  const { hostDaemon, received, closes } = setup();
  deliver(hostDaemon, "hello");
  await expect.poll(closes).toBe(1);
  expect(received).toEqual([]);
});

test("closing a loopback WebSocket notifies the worker without a browser exception", async () => {
  let closes = 0;
  const link = openSocketLink("ws://127.0.0.1:1/api/terminal/records", {
    open: () => undefined,
    message: () => undefined,
    close: () => void closes++,
  });
  expect(() => link.close()).not.toThrow();
  await expect.poll(() => closes).toBe(1);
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

test("closes the Relay tunnel once without opening when the Host daemon rejects the local channel", async () => {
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

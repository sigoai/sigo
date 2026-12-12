import { expect, test } from "vitest";

import { serveRecordPort, type RecordPortEnd } from "../src/record-port.ts";

// Managed Host daemon talks directly to the data channel worker over MessagePort (SIGO-289): this side
// hands record bytes verbatim to the data channel, applies downstream backpressure from client acks,
// and ends the channel when either side closes.

/** Stub for Electron MessagePortMain: records sent messages and lets tests deliver messages or close from the "client" side. */
function fakePort() {
  const sent: unknown[] = [];
  const listeners = {
    message: [] as ((event: { data: unknown }) => void)[],
    close: [] as (() => void)[],
  };
  let closed = false;
  const port: RecordPortEnd = {
    postMessage: (message) => void sent.push(message),
    on(event: "message" | "close", listener: never) {
      (listeners[event] as unknown[]).push(listener);
    },
    start: () => undefined,
    close: () => {
      closed = true;
    },
  };
  return {
    port,
    sent,
    closed: () => closed,
    deliver: (data: unknown) => listeners.message.forEach((listener) => listener({ data })),
    hangUp: () => listeners.close.forEach((listener) => listener()),
  };
}

function channelSpy() {
  const received: Uint8Array[] = [];
  let closes = 0;
  return {
    received,
    closes: () => closes,
    channel: {
      receive: (bytes: Uint8Array) => void received.push(bytes),
      close: () => void closes++,
    },
  };
}

test("上行记录字节交给数据通道，下行字节原样发到端口", () => {
  const remote = fakePort();
  const spy = channelSpy();
  let transport: Parameters<Parameters<typeof serveRecordPort>[1]>[0] | undefined;
  expect(
    serveRecordPort(remote.port, (opened) => {
      transport = opened;
      return spy.channel;
    }),
  ).toBe(true);
  remote.deliver(new Uint8Array([1, 2, 3]));
  expect(spy.received).toEqual([new Uint8Array([1, 2, 3])]);
  expect(transport?.send(new Uint8Array([9, 9]))).toBe(2);
  expect(remote.sent).toEqual([new Uint8Array([9, 9])]);
});

test("待写字节按客户端确认减少，确认清零后 drained 才放行", async () => {
  const remote = fakePort();
  let transport: Parameters<Parameters<typeof serveRecordPort>[1]>[0] | undefined;
  serveRecordPort(remote.port, (opened) => {
    transport = opened;
    return channelSpy().channel;
  });
  if (!transport) throw new Error("没有打开通道");
  expect(transport.send(new Uint8Array(1000))).toBe(1000);
  expect(transport.send(new Uint8Array(500))).toBe(1500);
  let drained = false;
  const waiting = transport.drained().then(() => {
    drained = true;
  });
  remote.deliver({ ack: 1000 });
  await Promise.resolve();
  expect(drained).toBe(false);
  expect(transport.send(new Uint8Array(1))).toBe(501);
  remote.deliver({ ack: 501 });
  await waiting;
  expect(drained).toBe(true);
});

test("客户端关掉端口：数据通道结束，等排空的放行", async () => {
  const remote = fakePort();
  const spy = channelSpy();
  let transport: Parameters<Parameters<typeof serveRecordPort>[1]>[0] | undefined;
  serveRecordPort(remote.port, (opened) => {
    transport = opened;
    return spy.channel;
  });
  transport?.send(new Uint8Array(10));
  const waiting = transport?.drained();
  remote.hangUp();
  await waiting;
  expect(spy.closes()).toBe(1);
});

test("数据通道结束时关掉端口", () => {
  const remote = fakePort();
  let transport: Parameters<Parameters<typeof serveRecordPort>[1]>[0] | undefined;
  serveRecordPort(remote.port, (opened) => {
    transport = opened;
    return channelSpy().channel;
  });
  transport?.close("shutdown");
  expect(remote.closed()).toBe(true);
});

test("不合格的消息或超额确认：结束通道并关掉端口，不继续处理", () => {
  for (const bad of ["hello", { ack: 0 }, { ack: 5 }]) {
    const remote = fakePort();
    const spy = channelSpy();
    serveRecordPort(remote.port, () => spy.channel);
    remote.deliver(bad);
    remote.deliver(new Uint8Array([1]));
    expect(spy.closes()).toBe(1);
    expect(spy.received).toEqual([]);
    expect(remote.closed()).toBe(true);
  }
});

test("closes the port and returns false when the Host daemon rejects the local owner session", () => {
  const remote = fakePort();
  expect(serveRecordPort(remote.port, () => undefined)).toBe(false);
  expect(remote.closed()).toBe(true);
});

import { expect, test } from "vitest";

import { createRelayDataCarrier, RelayCloseError } from "./client.ts";
import { createLocalPortChannelCarrier } from "./local-channel-carriers.ts";

class SocketFixture extends EventTarget {
  sent: (string | Uint8Array<ArrayBuffer>)[] = [];
  binaryType = "arraybuffer";
  bufferedAmount = 0;

  send(data: string | Uint8Array<ArrayBuffer>) {
    this.sent.push(data);
  }

  receive(data: string | ArrayBuffer) {
    this.dispatchEvent(new MessageEvent("message", { data }));
  }

  close(code = 1000, reason = "") {
    this.dispatchEvent(new CloseEvent("close", { code, reason }));
  }

  connect(signal = new AbortController().signal) {
    return createRelayDataCarrier(this as unknown as WebSocket, signal);
  }
}

test("opens on pairing, delivers buffered data in order, and releases send credit on a receipt", async () => {
  const socket = new SocketFixture();
  const { carrier } = socket.connect();
  socket.receive("paired");
  socket.receive(Uint8Array.of(0, 0xff).buffer);
  const marker = "receipt 00000000-0000-4000-8000-000000000000";
  socket.receive(marker);
  const messages: Uint8Array<ArrayBuffer>[] = [];
  carrier.onMessage((bytes) => messages.push(bytes));
  await carrier.open();
  expect(messages).toEqual([Uint8Array.of(0, 0xff)]);
  expect(socket.sent).toEqual([marker]);
  for (let index = 0; index < 16; index++) await carrier.send(Uint8Array.of(index));
  const waiting = carrier.send(Uint8Array.of(16));
  expect(socket.sent).toHaveLength(17);
  socket.receive("received");
  await waiting;
  expect(socket.sent.at(-1)).toEqual(Uint8Array.of(16));
});

test("preserves the retryable close code before pairing", async () => {
  const socket = new SocketFixture();
  const { carrier } = socket.connect();
  carrier.onMessage(() => undefined);
  const opening = carrier.open();
  socket.close(4410, "relay_dial_timeout");
  await expect(opening).rejects.toBeInstanceOf(RelayCloseError);
  await expect(opening).rejects.toMatchObject({ code: 4410, retryable: true });
});

test.each(["send", "writable", "full-window"])(
  "a close between open and %s rejects the operation",
  async (mode) => {
    const socket = new SocketFixture();
    const abort = new AbortController();
    const { carrier } = socket.connect(abort.signal);
    socket.receive("paired");
    carrier.onMessage(() => undefined);
    if (mode === "full-window") {
      for (let i = 0; i < 16; i++) await carrier.send(Uint8Array.of(i));
    }
    const before = socket.sent.length;
    const writing = mode === "writable" ? carrier.writable() : carrier.send(Uint8Array.of(1));
    // Closing after the pairing continuation but before admission must not leave a new waiter.
    queueMicrotask(() => abort.abort(new Error("closed")));
    await expect(writing).rejects.toThrow("closed");
    expect(socket.sent).toHaveLength(before);
  },
);

test("the Local port never posts a frame after its close marker", async () => {
  const abort = new AbortController();
  const sent: unknown[] = [];
  const port = Object.assign(new EventTarget(), {
    postMessage: (message: unknown) => sent.push(message),
    close: () => undefined,
  });
  const carrier = createLocalPortChannelCarrier(port as unknown as MessagePort, abort.signal);
  const writing = carrier.send(Uint8Array.of(1));
  await Promise.resolve();
  await Promise.resolve();
  await Promise.resolve();
  abort.abort(new Error("closed"));
  await expect(writing).rejects.toThrow("closed");
  expect(sent).toEqual([null]);
});

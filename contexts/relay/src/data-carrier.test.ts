import { expect, test } from "vitest";

import { createRelayDataCarrier, RelayCloseError } from "./client.ts";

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

  connect() {
    const signal = new AbortController().signal;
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

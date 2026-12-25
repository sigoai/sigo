// @vitest-environment node
import type { ChannelManager } from "@sigo/relay/channel-client";
import type { Stream } from "@sigo/secure-channel";
import { afterEach, expect, test, vi } from "vitest";

import { serveTerminalRecords } from "./channel-operation.ts";
import { openChannelPortTransport } from "./stream-channel-transports.ts";

let cleanUp = () => {};
afterEach(() => cleanUp());

/** A stream that takes one message for each round trip, as the secure channel does. */
async function openSlow(maxMessageBytes: number) {
  const sent: string[] = [];
  const arrivals: (() => void)[] = [];
  const stream: Partial<Stream> = {
    messages: { [Symbol.asyncIterator]: () => ({ next: () => new Promise(() => {}) }) },
    send: (bytes) => {
      sent.push(new TextDecoder().decode(bytes));
      return new Promise((resolve) => arrivals.push(resolve));
    },
    reset() {},
  };
  const manager: Pick<ChannelManager, "openRawStream"> = {
    openRawStream: async () => stream as Stream,
  };
  const owner = new AbortController();
  const { port1, port2 } = new MessageChannel();
  serveTerminalRecords(
    manager,
    "key",
    { kind: "terminal-records", id: crypto.randomUUID(), maxMessageBytes },
    port2,
    owner.signal,
  );
  const open = vi.fn<() => void>();
  const transport = openChannelPortTransport(port1, { open, message() {}, close() {} });
  cleanUp = () => transport.close();
  await vi.waitFor(() => expect(open).toHaveBeenCalled());
  return {
    sent,
    send: (...texts: string[]) => {
      for (const text of texts) transport.send(new TextEncoder().encode(text));
    },
    arrive: () => arrivals.shift()?.(),
  };
}

test("records that wait for a round trip leave together and in order", async () => {
  const { sent, send, arrive } = await openSlow(100);
  send("a");
  await vi.waitFor(() => expect(sent).toEqual(["a"]));
  send("b", "c", "d");
  await new Promise((resolve) => setTimeout(resolve, 20));
  expect(sent).toEqual(["a"]);
  arrive();
  await vi.waitFor(() => expect(sent).toEqual(["a", "bcd"]));
});

test("a joined message stays within the size limit", async () => {
  const { sent, send, arrive } = await openSlow(4);
  send("a", "bcd", "ef", "g");
  await vi.waitFor(() => expect(sent).toHaveLength(1));
  await new Promise((resolve) => setTimeout(resolve, 20));
  arrive();
  await vi.waitFor(() => expect(sent).toHaveLength(2));
  arrive();
  await vi.waitFor(() => expect(sent.join("")).toBe("abcdefg"));
  expect(sent.every(({ length }) => length <= 4)).toBe(true);
});

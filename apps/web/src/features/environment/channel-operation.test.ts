// @vitest-environment node
import type { ChannelManager } from "@sigo/relay/channel-client";
import type { Stream } from "@sigo/secure-channel";
import { afterEach, expect, test, vi } from "vitest";

import { deferred } from "../../testing/deferred.ts";
import { serveTerminalRecords } from "./channel-operation.ts";
import { serveProtoStream } from "./channel-worker-proto-stream.ts";
import { openChannelPortTransport } from "./stream-channel-transports.ts";

let cleanUp = () => {};
afterEach(() => cleanUp());

function streamForTest(send: Stream["send"], reset: Stream["reset"]): Stream {
  return {
    id: 1,
    options: { priority: "interactive-terminal" },
    signal: new AbortController().signal,
    finished: new Promise(() => {}),
    messages: { [Symbol.asyncIterator]: () => ({ next: () => new Promise(() => {}) }) },
    send,
    reset,
    close() {},
  };
}

/** A stream that takes one message for each round trip, as the secure channel does. */
async function openSlow(maxMessageBytes: number) {
  const sent: string[] = [];
  const arrivals: (() => void)[] = [];
  const stream = streamForTest((bytes) => {
    sent.push(new TextDecoder().decode(bytes));
    return new Promise((resolve) => arrivals.push(resolve));
  }, vi.fn());
  const manager: Pick<ChannelManager, "openRawStream"> = {
    openRawStream: async () => stream,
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

test("a late terminal stream is reset after its owner leaves", async () => {
  const opening = deferred<Stream>();
  const owner = new AbortController();
  const { port1, port2 } = new MessageChannel();
  cleanUp = () => port1.close();
  serveTerminalRecords(
    { openRawStream: () => opening.promise },
    "key",
    { kind: "terminal-records", id: crypto.randomUUID(), maxMessageBytes: 1024 },
    port2,
    owner.signal,
  );
  owner.abort();
  const reset = vi.fn();
  opening.resolve(streamForTest(vi.fn(), reset));
  await opening.promise;
  expect(reset).toHaveBeenCalledOnce();
});

test("closing a proto port ends the open even while the owner stays active", async () => {
  const owner = new AbortController();
  const { port1, port2 } = new MessageChannel();
  cleanUp = () => owner.abort();
  let opening: AbortSignal | undefined;
  serveProtoStream(
    {
      openRawStream: (_key, _options, signal) => {
        opening = signal;
        return new Promise(() => {});
      },
    },
    "key",
    { kind: "proto-stream", priority: "interactive-terminal" },
    port2,
    owner.signal,
  );
  port1.close();
  await vi.waitFor(() => expect(opening?.aborted).toBe(true));
  expect(owner.signal.aborted).toBe(false);
});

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

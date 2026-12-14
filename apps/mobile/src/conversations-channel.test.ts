import { expect, test, vi } from "vitest";

import { conversationsClientFor } from "./conversations-channel.ts";
import type {
  EnvironmentConnection,
  RecordsTunnel,
  StreamChannel,
} from "./environment/connection.ts";

const reference = { environmentId: "env", coreId: "core", address: "t1" };
const decoder = new TextDecoder();
const encoder = new TextEncoder();

/** Message-framed fake tunnel: each pushed frame arrives as one chunk; sent frames are decoded. */
function fakeTunnel() {
  const queue: Uint8Array[] = [];
  let wake: (() => void) | undefined;
  let closed = false;
  const sent: unknown[] = [];
  const tunnel: RecordsTunnel = {
    head: { status: 200 },
    body: {
      [Symbol.asyncIterator]: () => ({
        next: async (): Promise<IteratorResult<Uint8Array>> => {
          for (;;) {
            const chunk = queue.shift();
            if (chunk) return { value: chunk, done: false };
            if (closed) return { value: undefined, done: true };
            await new Promise<void>((resolve) => {
              wake = resolve;
            });
          }
        },
      }),
    },
    send: vi.fn(async (message: Uint8Array) => {
      sent.push(JSON.parse(decoder.decode(message)));
    }),
    close: () => {
      closed = true;
      wake?.();
    },
  };
  const push = (frame: object) => {
    queue.push(encoder.encode(JSON.stringify(frame)));
    wake?.();
  };
  return { tunnel, sent, push };
}

test("Chat opens a records stream and receives conversation messages", async () => {
  const { tunnel, sent, push } = fakeTunnel();
  const channels: (StreamChannel | undefined)[] = [];
  const open = vi.fn(async (_signal: AbortSignal, channel?: StreamChannel) => {
    channels.push(channel);
    return tunnel;
  });
  const environment: EnvironmentConnection = {
    id: "env",
    post: vi.fn(),
    join: vi.fn(async () => undefined),
    openRecords: open,
  };

  const client = conversationsClientFor(environment);
  expect(conversationsClientFor(environment)).toBe(client);
  const stop = client.watch(reference, () => undefined);

  await vi.waitFor(() => expect(sent).toEqual([{ id: 1, op: "open", reference, resume: {} }]));
  expect(channels).toEqual(["conversations"]);
  push({ id: 1, op: "opened", conversationId: "c1", entries: [] });
  await vi.waitFor(() => expect(client.getState(reference).status).toBe("open"));
  stop();
  client.dispose();
});

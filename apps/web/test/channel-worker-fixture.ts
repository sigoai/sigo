import { z } from "zod";

import {
  channelPortOutputSchema,
  type ChannelPortInput,
} from "../src/features/environment/channel-port.ts";

const environmentId = "0f687ef9-a99b-46e9-87f3-76a79ef8e7e2";
const id = crypto.randomUUID();
const accountId = new URL(location.href).searchParams.get("account") ?? "fixture-account";
const worker = new SharedWorker(new URL("./channel-worker-fixture.worker.ts", import.meta.url), {
  type: "module",
  name: "inbox-test",
});
const output = document.querySelector("output")!;
const post = (message: ChannelPortInput) => worker.port.postMessage(message, []);
worker.port.addEventListener("message", ({ data }: MessageEvent<unknown>) => {
  const decoded = channelPortOutputSchema.parse(data);
  if (decoded.kind !== "inbox" || !decoded.state.cursor) return;
  const { cursor, live } = decoded.state;
  output.dataset.generation = cursor.generation;
  output.dataset.seq = String(cursor.seq);
  output.dataset.live = String(live);
});
worker.port.start();
window.addEventListener("pagehide", () => post({ kind: "detach", id }));
post({
  kind: "attach",
  id,
  scope: {
    service: location.origin,
    accountId,
    environmentId,
    identityPin: "fixture-pin",
    certificate: {
      environmentId,
      notAfter: Date.now() + 30_000,
      protocolVersion: 2,
      publicKey: "B" + "A".repeat(86),
      signature: "A".repeat(86),
    },
  },
});

const result = z.union([
  z.object({ watching: z.literal(true) }),
  z.object({ released: z.number() }),
]);
const encoder = new TextEncoder();
for (const [operation, name] of [
  ["watch", "Watch"],
  ["read", "Read released count"],
] as const) {
  const button = document.createElement("button");
  button.textContent = name;
  button.addEventListener("click", () => {
    const channel = new MessageChannel();
    worker.port.postMessage(
      {
        kind: "proto-stream",
        id,
        priority: "metadata",
        metadata: Array.from(encoder.encode(operation)),
      } satisfies ChannelPortInput,
      [channel.port2],
    );
    channel.port1.addEventListener("message", ({ data }: MessageEvent<unknown>) => {
      if (
        typeof data !== "object" ||
        data === null ||
        !("type" in data) ||
        data.type !== "data" ||
        !("bytes" in data) ||
        !(data.bytes instanceof Uint8Array)
      )
        return;
      const state = result.parse(JSON.parse(new TextDecoder().decode(data.bytes)));
      if ("watching" in state) output.dataset.watching = String(state.watching);
      else output.dataset.released = String(state.released);
    });
    channel.port1.start();
  });
  document.body.append(button);
}

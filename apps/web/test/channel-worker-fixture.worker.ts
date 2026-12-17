import {
  createProto,
  encodeMessageFrame,
  encodeOpenHeader,
  InboxService,
  InboxSnapshotSchema,
} from "@sigo/daemon-protocol";
import { CHANNEL_PING_PATH } from "@sigo/relay/contract";
import { createMemoryCarrierPair, openInitiator, acceptResponder } from "@sigo/secure-channel";
import { z } from "zod";

import { createChannelWorkerHost } from "../src/features/environment/channel-worker-host.ts";

const encode = (data: unknown) => new TextEncoder().encode(JSON.stringify(data));

const attach = createChannelWorkerHost(
  () => async (environmentId, earlyData, signal) => {
    const [client, host] = createMemoryCarrierPair();
    const keys = await crypto.subtle.generateKey({ name: "ECDH", namedCurve: "P-256" }, false, [
      "deriveBits",
    ]);
    const identity = await crypto.subtle.generateKey(
      { name: "ECDSA", namedCurve: "P-256" },
      false,
      ["sign", "verify"],
    );
    const environmentKey = { environmentId, ...keys };
    const device = {
      publicKey: new Uint8Array(await crypto.subtle.exportKey("raw", identity.publicKey)),
      async sign(bytes: Uint8Array<ArrayBuffer>) {
        return new Uint8Array(
          await crypto.subtle.sign({ name: "ECDSA", hash: "SHA-256" }, identity.privateKey, bytes),
        );
      },
    };
    signal.addEventListener("abort", () => client.close(), { once: true });
    void acceptResponder(host, { environmentKey, verifyDevice: () => "trusted" })
      .then(async (server) => {
        let released = 0;
        const route = z.object({ path: z.string() });
        server.onStream((operation) => {
          void (async () => {
            const { path } = route.parse(
              JSON.parse(new TextDecoder().decode(operation.options.metadata)),
            );
            for await (const _ of operation.messages) {
              /* Read the request body. */
            }
            if (path === CHANNEL_PING_PATH) {
              await operation.send(encode({ status: 204, headers: {} }));
              operation.close();
              return;
            }
            await operation.send(encode({ status: 200, headers: {} }));
            if (path === "/api/fixture/watch") {
              await operation.send(encode({ watching: true }));
              await operation.finished;
              released++;
            } else {
              await operation.send(encode({ released }));
              operation.close();
            }
          })().catch(() => operation.reset());
        });
        const generation = crypto.randomUUID();
        const { streamInbox } = InboxService.method;
        const snapshot = (seq: number) =>
          encodeMessageFrame(
            streamInbox.output,
            createProto(streamInbox.output, {
              cursor: { id: generation, seq },
              event: {
                case: "snapshot",
                value: createProto(InboxSnapshotSchema, { entries: [], hasFallback: false }),
              },
            }),
          );
        const stream = server.openStream({
          priority: "metadata",
          metadata: encodeOpenHeader({ method: streamInbox.path }),
        });
        let seq = 1;
        await stream.send(snapshot(seq));
        const timer = setInterval(() => {
          void stream.send(snapshot(++seq)).catch(() => clearInterval(timer));
        }, 100);
        void server.closed.then(() => clearInterval(timer));
      })
      .catch(() => host.close());
    return {
      session: await openInitiator(client, {
        environmentKey,
        device,
        ...(earlyData && { earlyData }),
      }),
    };
  },
  { protoHandlers: {} },
);

globalThis.addEventListener("connect", (event: Event) => {
  if (event instanceof MessageEvent && event.ports[0]) attach(event.ports[0]);
});

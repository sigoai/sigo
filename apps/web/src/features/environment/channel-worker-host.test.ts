// @vitest-environment node
import { CHANNEL_PING_PATH } from "@sigo/relay/contract";
import { createMemoryCarrierPair, openLocalSession, type Session } from "@sigo/secure-channel";
import { expect, test, vi } from "vitest";

import { channelPortOutputSchema, type ChannelScope } from "./channel-port.ts";
import { createChannelWorkerHost } from "./channel-worker-host.ts";

const scope: ChannelScope = {
  service: "https://example.com",
  accountId: "account",
  environmentId: "cb207d1c-6518-4b54-9d4b-1593219143d2",
  identityPin: "",
};

test("each tab releases its hidden lease after five minutes and another tab can keep the channel", async () => {
  vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout", "setInterval", "clearInterval"] });
  const sessions: Session[] = [];
  const closed: Session[] = [];
  const attach = createChannelWorkerHost(() => async () => {
    const [client, host] = createMemoryCarrierPair();
    const [session, server] = await Promise.all([
      openLocalSession(client, "initiator"),
      openLocalSession(host, "responder"),
    ]);
    sessions.push(server);
    void server.closed.then(() => closed.push(server));
    server.onStream((stream) => {
      void (async () => {
        const meta = new TextDecoder().decode(stream.options.metadata);
        const ping = meta.includes(CHANNEL_PING_PATH);
        const head = new TextEncoder().encode(
          JSON.stringify({ status: ping ? 204 : 200, headers: {} }),
        );
        await stream.send(head);
        if (ping) stream.close();
      })().catch(() => stream.reset());
    });
    return { session, earlyAccepted: false };
  });
  function tab() {
    const { port1: client, port2: worker } = new MessageChannel();
    attach(worker);
    const id = crypto.randomUUID();
    const send = (message: object) => client.postMessage({ id, ...message }, []);
    const live = () =>
      new Promise<void>((resolve) => {
        const onMessage = ({ data }: MessageEvent<unknown>) => {
          const message = channelPortOutputSchema.safeParse(data);
          if (
            message.success &&
            message.data.kind === "status" &&
            message.data.state.status === "live"
          ) {
            client.removeEventListener("message", onMessage);
            resolve();
          }
        };
        client.addEventListener("message", onMessage);
      });
    client.start();
    const ready = live();
    send({ kind: "attach", scope });
    return {
      ready,
      live,
      send,
      close() {
        client.close();
        worker.close();
      },
    };
  }

  const first = tab();
  const second = tab();
  try {
    await Promise.all([first.ready, second.ready]);
    expect(sessions).toHaveLength(1);
    first.send({ kind: "visibility", visible: false });
    await vi.advanceTimersByTimeAsync(0);
    await vi.advanceTimersByTimeAsync(5 * 60_000);
    expect(closed).toHaveLength(0);
    second.send({ kind: "visibility", visible: false });
    await vi.advanceTimersByTimeAsync(0);
    await vi.advanceTimersByTimeAsync(5 * 60_000 - 1);
    expect(closed).toHaveLength(0);
    await vi.advanceTimersByTimeAsync(1);
    expect(closed).toHaveLength(1);

    const restored = first.live();
    first.send({ kind: "visibility", visible: true });
    await restored;
    expect(sessions).toHaveLength(2);
  } finally {
    first.close();
    second.close();
    for (const session of sessions) session.close();
    vi.useRealTimers();
  }
});

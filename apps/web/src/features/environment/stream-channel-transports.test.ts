// @vitest-environment node
import { createDaemonRpcServer, EnvironmentService, InboxService } from "@sigo/daemon-protocol";
import { createMemoryCarrierPair, openLocalSession, type Session } from "@sigo/secure-channel";
import { expect, test, vi } from "vitest";

import type { ChannelScope } from "./channel-port.ts";
import { createChannelWorkerHost } from "./channel-worker-host.ts";
import { openChannelPortTransport, type StreamCloseReason } from "./stream-channel-transports.ts";

const scope: ChannelScope = {
  service: "https://example.com",
  accountId: "account",
  environmentId: "cb207d1c-6518-4b54-9d4b-1593219143d2",
  identityPin: "",
};

test("a hidden page learns why its terminal stream was refused, and can open one once visible", async () => {
  vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout", "setInterval", "clearInterval"] });
  const sessions: Session[] = [];
  const attach = createChannelWorkerHost(() => async () => {
    const [client, host] = createMemoryCarrierPair();
    const [session, server] = await Promise.all([
      openLocalSession(client, "initiator"),
      openLocalSession(host, "responder"),
    ]);
    sessions.push(server);
    const daemon = createDaemonRpcServer(server);
    daemon.handleUnary(EnvironmentService.method.ping, () => ({}));
    // The Inbox stays silent until the page releases it.
    daemon.handleServerStream(
      InboxService.method.streamInbox,
      // oxlint-disable-next-line require-yield -- A stream without events is the case under test.
      async function* (_input, { signal }) {
        await new Promise<void>((resolve) => {
          signal.addEventListener("abort", () => resolve(), { once: true });
        });
      },
    );
    return { session, earlyAccepted: false };
  });
  const { port1: page, port2: worker } = new MessageChannel();
  attach(worker);
  const id = crypto.randomUUID();
  const send = (message: object, ports: MessagePort[] = []) =>
    page.postMessage({ id, ...message }, ports);
  function openTerminal() {
    const { port1, port2 } = new MessageChannel();
    send({ kind: "terminal-records", maxMessageBytes: 1024 }, [port2]);
    let close = () => {};
    const outcome = new Promise<StreamCloseReason | "open">((resolve) => {
      ({ close } = openChannelPortTransport(port1, {
        open: () => resolve("open"),
        message() {},
        close: resolve,
      }));
    });
    return { outcome, close };
  }

  try {
    send({ kind: "attach", scope });
    send({ kind: "visibility", visible: false });
    await vi.advanceTimersByTimeAsync(0);
    await vi.waitFor(() => expect(sessions).toHaveLength(1));
    await vi.advanceTimersByTimeAsync(5 * 60_000);
    expect(await openTerminal().outcome).toBe("hidden");

    send({ kind: "visibility", visible: true });
    const visible = openTerminal();
    expect(await visible.outcome).toBe("open");
    visible.close();
  } finally {
    page.close();
    worker.close();
    for (const session of sessions) session.close();
    vi.useRealTimers();
  }
});

test.each([
  ["the reason the channel Worker sends", { kind: "error", error: "revoked" }, "revoked"],
  ["a normal end", { kind: "end" }, "ended"],
  ["a message outside the protocol", { kind: "surprise" }, "closed"],
] as const)("the consumer receives %s", async (_name, message, reason) => {
  const { port1, port2 } = new MessageChannel();
  const closed = new Promise<StreamCloseReason>((resolve) => {
    openChannelPortTransport(port1, { open() {}, message() {}, close: resolve });
  });
  port2.postMessage(message);
  expect(await closed).toBe(reason);
  port2.close();
});

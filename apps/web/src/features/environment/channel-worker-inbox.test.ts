// @vitest-environment node
import {
  createDaemonRpcServer,
  createDaemonRpcSession,
  EnvironmentService,
  InboxService,
} from "@sigo/daemon-protocol";
import { ChannelPendingTrust } from "@sigo/relay/channel-client";
import { createMemoryCarrierPair, openLocalSession } from "@sigo/secure-channel";
import { afterEach, expect, test, vi } from "vitest";

import { channelPortOutputSchema, type ChannelDemand, type ChannelScope } from "./channel-port.ts";
import { createChannelWorkerHost } from "./channel-worker-host.ts";
import { WorkerProtoStream } from "./worker-proto-stream.ts";

// The account Inbox keeps every trusted computer connected in the background (SIGO-1281).

const environmentIds = Array.from({ length: 7 }, () => crypto.randomUUID());
const scopeOf = (environmentId: string): ChannelScope => ({
  service: "https://example.com",
  accountId: "account",
  environmentId,
  identityPin: "",
});

const CLOSED = "The Environment request was not sent.";
const cleanUps: (() => void)[] = [];
afterEach(() => {
  for (const cleanUp of cleanUps.splice(0)) cleanUp();
});

/** One Worker, whose computers trust this browser unless they are named in `untrusted`. */
function startWorker(untrusted: readonly string[] = []) {
  const connected: string[] = [];
  const asked: string[] = [];
  const pings: string[] = [];
  const attach = createChannelWorkerHost((scope, _read, _mark, enrollment) => async () => {
    const { environmentId } = scope;
    if (untrusted.includes(environmentId)) {
      if (enrollment.allowed()) asked.push(environmentId);
      throw new ChannelPendingTrust();
    }
    const [client, host] = createMemoryCarrierPair();
    const [session, server] = await Promise.all([
      openLocalSession(client, "initiator"),
      openLocalSession(host, "responder"),
    ]);
    connected.push(environmentId);
    const daemon = createDaemonRpcServer(server);
    daemon.handleUnary(EnvironmentService.method.ping, () => {
      pings.push(environmentId);
      return {};
    });
    daemon.handleServerStream(
      InboxService.method.streamInbox,
      async function* (_input, { signal }) {
        yield {
          cursor: { id: "0ac42c3c-6eb3-4346-98e4-31a73b3d5b55", seq: 1 },
          event: { case: "snapshot", value: { entries: [] } },
        };
        await new Promise<void>((resolve) =>
          signal.addEventListener("abort", () => resolve(), { once: true }),
        );
      },
    );
    cleanUps.push(() => server.close());
    return { session, earlyAccepted: false };
  });
  return { attach, connected, asked, pings };
}

function openTab(attach: ReturnType<typeof createChannelWorkerHost>, environmentId: string) {
  const { port1: client, port2: worker } = new MessageChannel();
  attach(worker);
  const id = crypto.randomUUID();
  const seen = { live: false, inbox: false };
  client.addEventListener("message", ({ data }: MessageEvent<unknown>) => {
    const message = channelPortOutputSchema.safeParse(data);
    if (!message.success) return;
    if (message.data.kind === "status") seen.live = message.data.state.status === "live";
    if (message.data.kind === "inbox") seen.inbox = message.data.state.live;
  });
  client.start();
  const send = (message: object, ports: MessagePort[] = []) =>
    client.postMessage({ id, ...message }, ports);
  const { rpc } = createDaemonRpcSession({
    open(options) {
      const { port1, port2 } = new MessageChannel();
      send(
        {
          kind: "proto-stream",
          priority: options.priority,
          ...(options.metadata && { metadata: Array.from(options.metadata) }),
        },
        [port2],
      );
      return new WorkerProtoStream(
        port1,
        options,
        (_code, message) => new Error(message),
        () => false,
      );
    },
    isGateError: () => false,
  });
  cleanUps.push(() => {
    client.close();
    worker.close();
  });
  return {
    seen,
    open: (demand: ChannelDemand) =>
      send({ kind: "attach", scope: scopeOf(environmentId), demand }),
    demand: (demand: ChannelDemand) => send({ kind: "demand", demand }),
    ping: () =>
      rpc.unary(EnvironmentService.method.ping, {}, { signal: AbortSignal.timeout(2_000) }),
  };
}

test("the Inbox of more computers than the prewarm budget stays live", async () => {
  const { attach } = startWorker();
  const tabs = environmentIds.map((environmentId) => openTab(attach, environmentId));
  for (const tab of tabs) tab.open("inbox");
  await vi.waitFor(() => expect(tabs.map(({ seen }) => seen.inbox)).toEqual(tabs.map(() => true)), {
    timeout: 5_000,
  });
});

test("leaving a Cloud computer releases the channel unless another tab still has it open", async () => {
  const [first = ""] = environmentIds;
  const { attach, connected } = startWorker();
  const one = openTab(attach, first);
  const two = openTab(attach, first);
  one.open("current");
  two.open("current");
  await vi.waitFor(() => expect(one.seen.live && two.seen.live).toBe(true));
  one.demand("idle");
  await two.ping();
  two.demand("idle");
  await vi.waitFor(() => expect(one.seen.live || two.seen.live).toBe(false));
  await expect(one.ping()).rejects.toThrow(CLOSED);
  expect(connected).toEqual([first]);
});

test("a computer that does not trust this browser gets no request for its Inbox or a call", async () => {
  const [first = ""] = environmentIds;
  const { attach, asked } = startWorker([first]);
  const tab = openTab(attach, first);
  tab.open("inbox");
  await expect(tab.ping()).rejects.toThrow(CLOSED);
  await new Promise((resolve) => setTimeout(resolve, 300));
  expect(asked).toEqual([]);
  expect(tab.seen.live).toBe(false);
  // The person opens it: only now may it ask.
  tab.demand("current");
  await vi.waitFor(() => expect(asked).toEqual([first]));
});

test("a background call runs on a connected computer and never connects one", async () => {
  const [first = "", second = ""] = environmentIds;
  const { attach, connected, pings } = startWorker();
  const followed = openTab(attach, first);
  followed.open("inbox");
  await vi.waitFor(() => expect(followed.seen.inbox).toBe(true));
  await followed.ping();
  expect(pings).toEqual([first]);

  const waiting = openTab(attach, second);
  waiting.open("inbox");
  await expect(waiting.ping()).rejects.toThrow(CLOSED);
  expect(pings).toEqual([first]);
  expect(connected.filter((id) => id === second)).toHaveLength(0);
});

test("the Inbox of one tab goes on while another tab has the computer in front and after it leaves", async () => {
  const [first = ""] = environmentIds;
  const { attach, connected } = startWorker();
  const inFront = openTab(attach, first);
  inFront.open("current");
  await vi.waitFor(() => expect(inFront.seen.inbox).toBe(true));
  const background = openTab(attach, first);
  background.open("inbox");
  await vi.waitFor(() => expect(background.seen.inbox).toBe(true));
  await background.ping();
  inFront.demand("inbox");
  await background.ping();
  expect(background.seen.inbox).toBe(true);
  expect(connected).toEqual([first]);
});

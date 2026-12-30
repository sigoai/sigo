// @vitest-environment node
import {
  createDaemonRpcServer,
  createProto,
  EnvironmentService,
  EnvironmentStreamService,
  InboxService,
  LayoutService,
  ReadTerminalPreviewsResponseSchema,
  TerminalDirectoryService,
  TerminalPreviewCaughtUpSchema,
  type MessageInit,
  type ProtoMessage,
  type ProtoMethodSpec,
} from "@sigo/daemon-protocol";
import { ChannelPendingTrust } from "@sigo/relay/channel-client";
import { createMemoryCarrierPair, openLocalSession, type Session } from "@sigo/secure-channel";
import { expect, test, vi } from "vitest";

import {
  channelPortOutputSchema,
  ENVIRONMENT_TOPIC,
  LAYOUTS_TOPIC,
  TERMINAL_PREVIEWS_TOPIC,
  type ChannelScope,
} from "./channel-port.ts";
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
    const daemon = createDaemonRpcServer(server);
    daemon.handleUnary(EnvironmentService.method.ping, () => ({}));
    daemon.handleServerStream(InboxService.method.streamInbox, (_input, { signal }) => ({
      [Symbol.asyncIterator]: () => ({
        next: () =>
          new Promise<IteratorResult<never>>((resolve) =>
            signal.addEventListener("abort", () => resolve({ value: undefined, done: true }), {
              once: true,
            }),
          ),
      }),
    }));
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

test("only an attachment that a person has in front may ask the computer for approval", async () => {
  const allowed: (() => boolean)[] = [];
  const attach = createChannelWorkerHost((_scope, _read, _mark, enrollment) => {
    allowed.push(() => enrollment.allowed());
    return () => Promise.reject(new ChannelPendingTrust());
  });
  const { port1: client, port2: worker } = new MessageChannel();
  attach(worker);
  client.start();
  const id = crypto.randomUUID();
  const mayAsk = async (message: object) => {
    client.postMessage({ id, ...message }, []);
    await vi.waitFor(() => expect(allowed).toHaveLength(1));
    // Messages of one port arrive in order, before this timer.
    await new Promise((resolve) => setTimeout(resolve, 20));
    return allowed[0]?.();
  };
  try {
    expect(await mayAsk({ kind: "attach", scope, demand: "call" })).toBe(false);
    expect(await mayAsk({ kind: "demand", demand: "current" })).toBe(true);
    expect(await mayAsk({ kind: "demand", demand: "call" })).toBe(false);
    expect(await mayAsk({ kind: "demand", demand: "recent" })).toBe(false);
  } finally {
    client.close();
    worker.close();
  }
});

test("a failed approval cancellation remains retryable and concurrent callers share the result", async () => {
  let rejectFirst!: (error: Error) => void;
  const first = new Promise<void>((_, reject) => {
    rejectFirst = reject;
  });
  const cancel = vi
    .fn<() => Promise<void>>()
    .mockReturnValueOnce(first)
    .mockResolvedValue(undefined);
  const attach = createChannelWorkerHost((_scope, _read, _mark, enrollment) => {
    return async () => {
      enrollment.pending({ code: "123456", expiresAt: Date.now() + 60_000 }, cancel);
      throw new ChannelPendingTrust();
    };
  });
  const { port1: client, port2: worker } = new MessageChannel();
  attach(worker);
  const id = crypto.randomUUID();
  const results = new Map<string, boolean>();
  let pending = false;
  client.addEventListener("message", (event: MessageEvent<unknown>) => {
    const parsed = channelPortOutputSchema.safeParse(event.data);
    if (!parsed.success) return;
    if (parsed.data.kind === "approval" && parsed.data.review) pending = true;
    if (parsed.data.kind === "approval-canceled") results.set(parsed.data.request, parsed.data.ok);
  });
  client.start();
  const request = () => {
    const requestId = crypto.randomUUID();
    client.postMessage({ kind: "cancel-approval", id, request: requestId }, []);
    return requestId;
  };
  try {
    client.postMessage({ kind: "attach", id, scope }, []);
    await vi.waitFor(() => expect(pending).toBe(true));
    const a = request();
    const b = request();
    await vi.waitFor(() => expect(cancel).toHaveBeenCalledOnce());
    rejectFirst(new Error("Computer unavailable"));
    await vi.waitFor(() => expect(results.size).toBe(2));
    expect([results.get(a), results.get(b)]).toEqual([false, false]);
    const retry = request();
    await vi.waitFor(() => expect(results.get(retry)).toBe(true));
    expect(cancel).toHaveBeenCalledTimes(2);
  } finally {
    client.close();
    worker.close();
  }
});

test("the shared subscriptions are named by the descriptors of their Protobuf methods", () => {
  expect(ENVIRONMENT_TOPIC).toBe(EnvironmentStreamService.method.streamEnvironment.path);
  expect(LAYOUTS_TOPIC).toBe(LayoutService.method.watchLayout.path);
  expect(TERMINAL_PREVIEWS_TOPIC).toBe(TerminalDirectoryService.method.streamTerminalPreviews.path);
});

test("tabs of one Computer share one mux stream for each of the four subscriptions", async () => {
  const opened: string[] = [];
  const ended: string[] = [];
  const sessions: Session[] = [];
  const cursor = { generation: "0ac42c3c-6eb3-4346-98e4-31a73b3d5b55", seq: 1 };
  const attach = createChannelWorkerHost(() => async () => {
    const [client, host] = createMemoryCarrierPair();
    const [session, server] = await Promise.all([
      openLocalSession(client, "initiator"),
      openLocalSession(host, "responder"),
    ]);
    sessions.push(server);
    const daemon = createDaemonRpcServer(server);
    function serve<I extends ProtoMessage, O extends ProtoMessage>(
      method: ProtoMethodSpec<I, O, "server_streaming">,
      frames: readonly MessageInit<O>[],
    ) {
      daemon.handleServerStream(method, async function* (_input, { signal }) {
        opened.push(method.path);
        yield* frames;
        await new Promise<void>((resolve) =>
          signal.addEventListener("abort", () => resolve(), { once: true }),
        );
        ended.push(method.path);
      });
    }
    daemon.handleUnary(EnvironmentService.method.ping, () => ({}));
    serve(EnvironmentStreamService.method.streamEnvironment, []);
    serve(InboxService.method.streamInbox, []);
    serve(LayoutService.method.watchLayout, [
      { coreId: "core-1", snapshot: { version: 3 }, cursor },
      { caughtUp: { cursor }, cursor },
    ]);
    serve(TerminalDirectoryService.method.streamTerminalPreviews, [
      {
        event: {
          case: "snapshot",
          value: createProto(ReadTerminalPreviewsResponseSchema, {
            previews: { "core-1:t1": "$ ls" },
          }),
        },
        cursor,
      },
      {
        event: { case: "caughtUp", value: createProto(TerminalPreviewCaughtUpSchema, { cursor }) },
        cursor,
      },
    ]);
    return { session, earlyAccepted: false };
  });

  const reference = { environmentId: scope.environmentId, coreId: "core-1", terminalId: "t1" };
  const targets = [
    { method: ENVIRONMENT_TOPIC },
    { method: LAYOUTS_TOPIC, params: { coreIds: ["core-1"] } },
    { method: TERMINAL_PREVIEWS_TOPIC, params: { references: [reference], lines: 4 } },
  ];
  const tabs = Array.from({ length: 3 }, () => {
    const { port1: client, port2: worker } = new MessageChannel();
    attach(worker);
    const id = crypto.randomUUID();
    const values = new Map<string, unknown>();
    client.addEventListener("message", ({ data }: MessageEvent<unknown>) => {
      const message = channelPortOutputSchema.safeParse(data);
      if (message.success && message.data.kind === "topic-state" && message.data.state.live)
        values.set(message.data.request, message.data.state.value);
    });
    client.start();
    // oxlint-disable-next-line unicorn/require-post-message-target-origin -- MessagePort.postMessage takes no targetOrigin argument.
    client.postMessage({ kind: "attach", id, scope });
    const requests = targets.map((target) => {
      const request = crypto.randomUUID();
      // oxlint-disable-next-line unicorn/require-post-message-target-origin -- MessagePort.postMessage takes no targetOrigin argument.
      client.postMessage({ kind: "topic-open", id, request, target });
      return request;
    });
    return {
      value: (index: number) => values.get(requests[index]!),
      // oxlint-disable-next-line unicorn/require-post-message-target-origin -- MessagePort.postMessage takes no targetOrigin argument.
      detach: () => client.postMessage({ kind: "detach", id }),
      close() {
        client.close();
        worker.close();
      },
    };
  });

  try {
    await vi.waitFor(() => {
      for (const tab of tabs) {
        expect(tab.value(1)).toEqual({ "core-1": { version: 3, value: null } });
        expect(tab.value(2)).toEqual({ "core-1:t1": "$ ls" });
      }
      expect(opened.toSorted((left, right) => left.localeCompare(right))).toEqual(
        [
          EnvironmentStreamService.method.streamEnvironment.path,
          InboxService.method.streamInbox.path,
          LayoutService.method.watchLayout.path,
          TerminalDirectoryService.method.streamTerminalPreviews.path,
        ].toSorted((left, right) => left.localeCompare(right)),
      );
    });
    expect(sessions).toHaveLength(1);

    // The streams stay open until the last tab leaves.
    tabs[0]!.detach();
    tabs[1]!.detach();
    await new Promise((resolve) => setTimeout(resolve, 50));
    expect(ended).toEqual([]);
    expect(opened).toHaveLength(4);
    tabs[2]!.detach();
    await vi.waitFor(() => expect(ended).toHaveLength(4));
  } finally {
    for (const tab of tabs) tab.close();
    for (const session of sessions) session.close();
  }
});

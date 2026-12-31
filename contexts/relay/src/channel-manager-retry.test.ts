import { createMemoryCarrierPair, openLocalSession } from "@sigo/secure-channel";
import { expect, test, vi } from "vitest";

import {
  createChannelManager,
  topicKey,
  TopicUnavailable,
  type ChannelTopic,
} from "./channel-client.ts";

test("a retry comes somewhere in the second half of its delay", async () => {
  vi.useFakeTimers();
  vi.spyOn(Math, "random").mockReturnValue(0);
  let attempts = 0;
  const manager = createChannelManager({
    connect() {
      attempts++;
      return Promise.reject(new Error("Host daemon restarting."));
    },
  });
  const path = "/sigo.terminals.v1.InboxService/StreamInbox";
  try {
    manager.subscribe(
      "computer",
      { key: topicKey({ path }), name: "Inbox", async *open() {} },
      () => {},
    );
    await vi.advanceTimersByTimeAsync(74);
    expect(attempts).toBe(1);
    await vi.advanceTimersByTimeAsync(1);
    expect(attempts).toBe(2);
  } finally {
    manager.dispose();
    vi.restoreAllMocks();
    vi.useRealTimers();
  }
});

test.each(["connection", "approval"])(
  "disconnect releases operations waiting for %s",
  async (stage) => {
    const started = vi.fn();
    const manager = createChannelManager({
      async connect() {
        if (stage === "connection") {
          started();
          return new Promise(() => {});
        }
        const [client, host] = createMemoryCarrierPair();
        const [session] = await Promise.all([
          openLocalSession(client, "initiator"),
          openLocalSession(host, "responder"),
        ]);
        started();
        return { session, approval: new Promise<void>(() => {}) };
      },
    });
    try {
      const rejected = vi.fn();
      void manager.ping("computer").catch(rejected);
      await vi.waitFor(() => expect(started).toHaveBeenCalledOnce());
      const waiting = stage === "approval" ? "pending-approval" : "connecting";
      await vi.waitFor(() => expect(manager.state("computer").status).toBe(waiting));
      manager.disconnect("computer");
      await vi.waitFor(() => expect(rejected).toHaveBeenCalledOnce());
    } finally {
      manager.dispose();
    }
  },
);

test("a probe after reconnect does not open a second stream for a retired retry", async () => {
  vi.useFakeTimers();
  const manager = createChannelManager({
    async connect() {
      const [client, host] = createMemoryCarrierPair();
      const [session] = await Promise.all([
        openLocalSession(client, "initiator"),
        openLocalSession(host, "responder"),
      ]);
      return { session, earlyAccepted: false };
    },
  });
  let opens = 0;
  const active = new Set<AbortSignal>();
  const definition: ChannelTopic<unknown> = {
    key: topicKey({ path: "/topic" }),
    name: "Inbox",
    async *open(_session, _cursor, signal) {
      if (++opens === 1) throw new TopicUnavailable();
      active.add(signal);
      const cursor = { generation: "0ac42c3c-6eb3-4346-98e4-31a73b3d5b55", seq: 1 };
      yield { kind: "snapshot", cursor, apply: () => "ready" };
      yield { kind: "caught-up", cursor };
      await new Promise<void>((resolve) =>
        signal.addEventListener("abort", () => resolve(), { once: true }),
      );
      active.delete(signal);
    },
  };
  try {
    manager.subscribe("computer", definition, () => {});
    await vi.advanceTimersByTimeAsync(0);
    expect(opens).toBe(1);
    manager.pause("computer");
    manager.probe("computer");
    await vi.advanceTimersByTimeAsync(0);
    expect(opens).toBe(2);
    manager.probe("computer");
    await vi.advanceTimersByTimeAsync(0);
    expect(active.size).toBe(1);
  } finally {
    manager.dispose();
    vi.useRealTimers();
  }
});

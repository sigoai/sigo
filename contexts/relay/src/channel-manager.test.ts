import {
  createMemoryCarrierPair,
  openInitiator,
  openLocalSession,
  acceptResponder,
  type Session,
  type Stream,
} from "@sigo/secure-channel";
import { expect, test, vi } from "vitest";
import { z } from "zod";

import {
  ChannelPendingTrust,
  ChannelRevoked,
  createChannelManager,
  readTopicFrames,
  topicKey,
  type ChannelTopic,
  type TopicState,
  TopicReader,
  TopicUnavailable,
} from "./channel-client.ts";
import { openChannelStream, readChannelEvents, readChannelStream } from "./channel-stream.ts";
import { RelayCloseError } from "./client.ts";
import {
  applyTopicPatch,
  CHANNEL_PING_PATH,
  RELAY_V2_CLOSE,
  topicCursorSchema,
  type TopicPublication,
} from "./contract.ts";

const cursor = { generation: "0ac42c3c-6eb3-4346-98e4-31a73b3d5b55", seq: 1 };
const topicPath = "/api/channel/topics/inbox";
const encode = (value: unknown) => new TextEncoder().encode(JSON.stringify(value));
const decode = (bytes: Uint8Array | undefined): unknown =>
  bytes && JSON.parse(new TextDecoder().decode(bytes));
const metadata = z.object({ path: z.string() });
/** Minimal topic over plain JSON frames, so these tests drive the manager without a context. */
function valueTopic(path: string): ChannelTopic<unknown> {
  return {
    key: topicKey({ path }),
    name: path.slice(path.lastIndexOf("/") + 1),
    async *open(session, cursor, signal) {
      const stream = await openChannelStream(
        session,
        path,
        { priority: "metadata", compressible: true },
        { method: "POST", body: { subscription: true, cursor } },
        signal,
      );
      try {
        const { head, body } = await readChannelStream(stream);
        if (head.status === 503) throw new TopicUnavailable();
        if (head.status !== 200) throw new Error("Topic subscription refused.");
        for await (const frame of readTopicFrames(body)) {
          if (frame.kind === "caught-up") yield frame;
          else if (frame.kind === "snapshot") {
            if (frame.value === undefined) throw new Error("Missing topic snapshot value.");
            yield { ...frame, apply: () => frame.value };
          } else yield { ...frame, apply: (before) => applyTopicPatch(before, frame.changes) };
        }
      } finally {
        stream.reset();
      }
    },
  };
}

const topic: ChannelTopic<unknown> = {
  ...valueTopic(topicPath),
  early: {
    intent: (applied) => ({ operation: topicPath, payload: encode({ cursor: applied }) }),
    accept(stream) {
      const route = metadata.safeParse(decode(stream.options.metadata));
      return route.success && route.data.path === topicPath ? pushedFrames(stream) : undefined;
    },
  },
};
async function* pushedFrames(stream: Stream): AsyncGenerator<TopicPublication<unknown>> {
  const { body } = await readChannelStream(stream, true);
  for await (const frame of readTopicFrames(body)) {
    if (frame.kind === "caught-up") yield frame;
    if (frame.kind === "snapshot") yield { ...frame, apply: () => frame.value };
  }
}

test("topic limits apply to UTF-8 bytes across transport chunks", async () => {
  const value = { title: "\u00e9\u00e9" };
  const serialized = encode(value);
  async function* body() {
    yield serialized.subarray(0, serialized.length - 3);
    yield serialized.subarray(serialized.length - 3);
    yield Uint8Array.of(10);
  }
  const events = readChannelEvents(body(), serialized.length);
  expect((await events.next()).value).toEqual(value);
  expect((await events.next()).done).toBe(true);
  await expect(readChannelEvents(body(), serialized.length - 1).next()).rejects.toThrow(
    "Topic publication exceeds the frame limit.",
  );
});

test("shared subscribers resume their applied cursor after a drop without replaying a mutation", async () => {
  const keys = await crypto.subtle.generateKey({ name: "ECDH", namedCurve: "P-256" }, true, [
    "deriveBits",
  ]);
  const device = await crypto.subtle.generateKey({ name: "ECDSA", namedCurve: "P-256" }, true, [
    "sign",
    "verify",
  ]);
  const signer = {
    publicKey: new Uint8Array(await crypto.subtle.exportKey("raw", device.publicKey)),
    async sign(bytes: Uint8Array<ArrayBuffer>) {
      return new Uint8Array(
        await crypto.subtle.sign({ name: "ECDSA", hash: "SHA-256" }, device.privateKey, bytes),
      );
    },
  };
  const admissions: unknown[] = [];
  const calls: string[] = [];
  let server: Session | undefined;
  async function reply(stream: Stream) {
    const { path } = metadata.parse(decode(stream.options.metadata));
    for await (const _body of stream.messages) calls.push(path);
    if (path === "raw:hold") {
      await stream.finished;
      return;
    }
    await stream.send(encode({ status: path === CHANNEL_PING_PATH ? 204 : 200, headers: {} }));
    if (path !== CHANNEL_PING_PATH) await stream.send(encode({ saved: true }));
    stream.close();
  }
  const manager = createChannelManager({
    async connect(environmentId, earlyData, signal) {
      const [client, host] = createMemoryCarrierPair();
      signal.addEventListener("abort", () => client.close(), { once: true });
      const environmentKey = { ...keys, environmentId };
      void acceptResponder(host, { environmentKey, verifyDevice: () => "trusted" }).then(
        async (session) => {
          server = session;
          session.onStream((stream) => void reply(stream).catch(() => stream.reset()));
          if (!earlyData) throw new Error("Missing early topic.");
          admissions.push(decode(earlyData.payload));
          const stream = session.openStream({
            priority: "metadata",
            metadata: encode({ path: topicPath }),
          });
          const head = JSON.stringify({ status: 200, headers: {} });
          const snapshot = JSON.stringify({ kind: "snapshot", cursor, value: "Ready" });
          const watermark = JSON.stringify({ kind: "caught-up", cursor });
          await stream.send(
            new TextEncoder().encode(
              head + "\n" + (admissions.length === 1 ? snapshot + "\n" : "") + watermark + "\n",
            ),
          );
        },
      );
      return {
        session: await openInitiator(client, {
          environmentKey,
          device: signer,
          ...(earlyData && { earlyData }),
        }),
      };
    },
  });
  try {
    const statuses: string[] = [];
    let first: TopicState<unknown> | undefined;
    let second: TopicState<unknown> | undefined;
    const status = manager.observe("computer", (next) => statuses.push(next.status));
    const stopFirst = manager.subscribe("computer", topic, (next) => {
      first = next;
    });
    const stopSecond = manager.subscribe("computer", topic, (next) => {
      second = next;
    });
    await expect.poll(() => first).toMatchObject({ value: "Ready", live: true, cursor });
    expect(second).toEqual(first);
    expect(admissions).toEqual([{}]);

    await manager.ping("computer");
    manager.probe("computer");
    await expect.poll(() => calls).toEqual([CHANNEL_PING_PATH, CHANNEL_PING_PATH]);

    stopFirst();
    const held = await manager.openRawStream("computer", {
      priority: "control",
      metadata: encode({ path: "raw:hold" }),
    });
    await held.send(encode({}));
    held.close();
    const uncertain = (async () => {
      for await (const _chunk of held.messages) {
        /* Wait until the channel drops. */
      }
    })().catch((error: unknown) => error);
    await expect.poll(() => calls).toEqual([CHANNEL_PING_PATH, CHANNEL_PING_PATH, "raw:hold"]);
    server?.close();
    expect(await uncertain).toBeInstanceOf(Error);
    await expect.poll(() => second).toMatchObject({ value: "Ready", live: false, cursor });
    manager.probe("computer");
    await expect.poll(() => second).toMatchObject({ value: "Ready", live: true, cursor });
    expect(admissions).toEqual([{}, { cursor }]);
    expect(calls).toEqual([CHANNEL_PING_PATH, CHANNEL_PING_PATH, "raw:hold"]);
    expect(statuses).toEqual(["offline", "connecting", "live", "offline", "connecting", "live"]);
    const terminal = await manager.openRawStream("computer", {
      priority: "interactive-terminal",
      metadata: encode({ path: "raw:terminal" }),
    });
    let closed = false;
    void server?.closed.then(() => {
      closed = true;
    });
    vi.useFakeTimers();
    stopSecond();
    await vi.advanceTimersByTimeAsync(2_100);
    expect(closed).toBe(false);
    terminal.reset();
    await vi.advanceTimersByTimeAsync(2_100);
    expect(closed).toBe(true);
    status();
  } finally {
    vi.useRealTimers();
    manager.dispose();
  }
});

test("a value topic commits the catch-up atomically and discards duplicate or retired stream frames", async () => {
  const streams: Stream[] = [];
  const servers: Session[] = [];
  const requests: unknown[] = [];
  const manager = createChannelManager({
    async connect() {
      const [client, host] = createMemoryCarrierPair();
      const [session, server] = await Promise.all([
        openLocalSession(client, "initiator"),
        openLocalSession(host, "responder"),
      ]);
      servers.push(server);
      server.onStream((stream) => {
        void (async () => {
          for await (const body of stream.messages) requests.push(decode(body));
          await stream.send(encode({ status: 200, headers: {} }));
          streams.push(stream);
        })().catch(() => stream.reset());
      });
      return { session, earlyAccepted: false };
    },
  });
  const events: TopicState<unknown>[] = [];
  const oldCursor = { ...cursor, seq: cursor.seq + 1 };
  const current = { generation: "aca62958-a3d7-4405-9433-3ed31afdddaf", seq: 1 };
  const send = (stream: Stream, ...frames: unknown[]) =>
    stream.send(
      new TextEncoder().encode(frames.map((frame) => JSON.stringify(frame) + "\n").join("")),
    );
  try {
    manager.subscribe("computer", valueTopic(topicPath), (state) => events.push(state), {
      cursor,
      value: { count: 1 },
    });
    await expect.poll(() => streams).toHaveLength(1);
    const first = streams[0]!;
    await send(first, {
      kind: "changes",
      from: cursor,
      cursor: oldCursor,
      changes: [{ op: "set", path: ["count"], value: 2 }],
    });
    expect(events.at(-1)).toEqual({ live: false, cursor, value: { count: 1 } });
    servers[0]?.close();
    manager.probe("computer");
    await expect.poll(() => streams).toHaveLength(2);
    expect(requests).toEqual([
      { subscription: true, cursor },
      { subscription: true, cursor },
    ]);
    const next = streams[1]!;
    await send(
      next,
      { kind: "snapshot", cursor: current, value: { count: 5 } },
      { kind: "caught-up", cursor: current },
    );
    await expect
      .poll(() => events.at(-1))
      .toEqual({ live: true, cursor: current, value: { count: 5 } });
    await send(first, { kind: "caught-up", cursor: oldCursor }).catch(() => undefined);
    const revision = { ...current, seq: 2 };
    const change = {
      kind: "changes",
      from: current,
      cursor: revision,
      changes: [{ op: "set", path: ["count"], value: 6 }],
    };
    await send(next, change, change);
    await expect.poll(() => events.at(-1)).toMatchObject({ cursor: revision, value: { count: 6 } });
    expect(events.filter((event) => event.live).map((event) => event.value)).toEqual([
      { count: 5 },
      { count: 6 },
    ]);
  } finally {
    manager.dispose();
  }
});

test("a topic reader seeds the manager with the wire value even when the view decoder omits fields", async () => {
  const reader = new TopicReader<string>();
  const value = { label: "Ready", version: 2 };
  async function* states() {
    yield { value, cursor, live: true };
  }
  const views = reader.readStates(
    states(),
    (raw) => z.object({ label: z.string() }).parse(raw).label,
    new AbortController().signal,
  );
  expect((await views.next()).value).toBe("Ready");
  expect(reader.seed).toEqual({ cursor, value });
  await views.return(undefined);
});

test("approval, host version, and authenticated revocation stay distinct from a carrier failure", async () => {
  vi.useFakeTimers();
  let attempts = 0;
  const manager = createChannelManager({
    async connect() {
      attempts++;
      if (attempts === 1) throw new ChannelPendingTrust();
      if (attempts === 2)
        throw new RelayCloseError(
          RELAY_V2_CLOSE.environment_update_required,
          "environment_update_required",
        );
      throw new ChannelRevoked();
    },
  });
  try {
    const states: string[] = [];
    manager.observe("computer", (state) => states.push(state.failure ?? state.status));
    manager.subscribe("computer", topic, () => {});
    await vi.advanceTimersByTimeAsync(0);
    expect(states.at(-1)).toBe("pending-approval");
    manager.probe("computer");
    await vi.advanceTimersByTimeAsync(0);
    expect(states.at(-1)).toBe("update-required");
    manager.probe("computer");
    await vi.advanceTimersByTimeAsync(0);
    expect(states.at(-1)).toBe("revoked");
    manager.probe("computer");
    await expect(manager.ping("computer")).rejects.toThrow("The Environment revoked this device.");
    expect(attempts).toBe(3);
  } finally {
    vi.useRealTimers();
    manager.dispose();
  }
});

test("a canceled raw stream leaves the shared channel and other streams live", async () => {
  const calls: string[] = [];
  let connects = 0;
  const manager = createChannelManager({
    async connect() {
      connects++;
      const [client, host] = createMemoryCarrierPair();
      const [session, server] = await Promise.all([
        openLocalSession(client, "initiator"),
        openLocalSession(host, "responder"),
      ]);
      server.onStream((stream) => {
        void (async () => {
          const { path } = metadata.parse(decode(stream.options.metadata));
          calls.push(path);
          if (path === CHANNEL_PING_PATH) {
            for await (const _ of stream.messages) {
              /* Consume ping body. */
            }
            await stream.send(encode({ status: 204, headers: {} }));
            stream.close();
            return;
          }
          await stream.send(encode({ path }));
          if (path === "raw:watch") await stream.finished;
          else stream.close();
        })().catch(() => stream.reset());
      });
      return { session, earlyAccepted: false };
    },
  });
  try {
    const controller = new AbortController();
    const watch = await manager.openRawStream(
      "computer",
      {
        priority: "metadata",
        metadata: encode({ path: "raw:watch" }),
      },
      controller.signal,
    );
    const messages = watch.messages[Symbol.asyncIterator]();
    expect(decode((await messages.next()).value)).toEqual({ path: "raw:watch" });
    const next = messages.next();
    controller.abort(new Error("Scope retired"));
    await expect(next).rejects.toThrow("Stream reset.");
    await manager.ping("computer");
    expect(calls).toEqual(["raw:watch", CHANNEL_PING_PATH]);
    expect(connects).toBe(1);
  } finally {
    manager.dispose();
  }
});

test("a temporarily unavailable Inbox retries without interrupting other Environment calls", async () => {
  let connections = 0;
  let subscriptions = 0;
  const manager = createChannelManager({
    async connect() {
      connections++;
      const [client, host] = createMemoryCarrierPair();
      const [session, server] = await Promise.all([
        openLocalSession(client, "initiator"),
        openLocalSession(host, "responder"),
      ]);
      server.onStream((stream) => {
        void (async () => {
          const { path } = metadata.parse(decode(stream.options.metadata));
          for await (const _ of stream.messages) {
            /* Consume the request. */
          }
          if (path === topicPath) {
            subscriptions++;
            const status = subscriptions === 1 ? 503 : 200;
            await stream.send(encode({ status, headers: {} }));
            if (status === 503) {
              await stream.send(encode({ error: "core_unavailable" }));
              stream.close();
              return;
            }
            const snapshot = JSON.stringify({ kind: "snapshot", cursor, value: "Ready" });
            const caughtUp = JSON.stringify({ kind: "caught-up", cursor });
            await stream.send(new TextEncoder().encode(snapshot + "\n" + caughtUp + "\n"));
          } else {
            await stream.send(encode({ status: 204, headers: {} }));
            stream.close();
          }
        })().catch(() => stream.reset());
      });
      return { session, earlyAccepted: false };
    },
  });
  try {
    let state: TopicState<unknown> | undefined;
    manager.subscribe("computer", topic, (next) => {
      state = next;
    });
    await expect.poll(() => subscriptions).toBe(1);
    await manager.ping("computer");
    await expect.poll(() => state).toMatchObject({ value: "Ready", live: true });
    expect(connections).toBe(1);
  } finally {
    manager.dispose();
  }
});

test("a probe retries a waiting topic at once from its applied cursor", async () => {
  const cursors: unknown[] = [];
  let topicStream: Stream | undefined;
  const manager = createChannelManager({
    async connect() {
      const [client, host] = createMemoryCarrierPair();
      const [session, server] = await Promise.all([
        openLocalSession(client, "initiator"),
        openLocalSession(host, "responder"),
      ]);
      server.onStream((stream) => {
        void (async () => {
          const { path } = metadata.parse(decode(stream.options.metadata));
          let body: unknown;
          for await (const bytes of stream.messages) body = decode(bytes);
          if (path !== topicPath) {
            await stream.send(encode({ status: 204, headers: {} }));
            stream.close();
            return;
          }
          cursors.push(z.object({ cursor: topicCursorSchema.optional() }).parse(body).cursor);
          topicStream = stream;
          await stream.send(encode({ status: 200, headers: {} }));
          const frames = [
            { kind: "snapshot", cursor, value: "Ready" },
            { kind: "caught-up", cursor },
          ];
          const sent = cursors.length === 1 ? frames : frames.slice(1);
          await stream.send(
            new TextEncoder().encode(sent.map((frame) => JSON.stringify(frame) + "\n").join("")),
          );
        })().catch(() => stream.reset());
      });
      return { session, earlyAccepted: false };
    },
  });
  try {
    const live: boolean[] = [];
    let closedAt = 0;
    let resumedAfter = Number.POSITIVE_INFINITY;
    manager.subscribe("computer", topic, (state) => {
      live.push(state.live);
      if (closedAt && !state.live) queueMicrotask(() => manager.probe("computer"));
      if (closedAt && state.live) resumedAfter = performance.now() - closedAt;
    });
    await expect.poll(() => live.at(-1)).toBe(true);
    closedAt = performance.now();
    topicStream?.reset();
    await expect.poll(() => cursors.length, { interval: 5 }).toBe(2);
    await expect.poll(() => live.at(-1)).toBe(true);
    expect(cursors[1]).toEqual(cursor);
    // Without the probe, the topic waits at least 150 ms before it subscribes again.
    expect(resumedAfter).toBeLessThan(140);
  } finally {
    manager.dispose();
  }
});

test("Mobile reuses a background channel, probes immediately, and resumes an expired cursor", async () => {
  const requests: unknown[] = [];
  const heartbeats: unknown[] = [];
  const servers: Session[] = [];
  const light = valueTopic("/api/environment/stream");
  const manager = createChannelManager({
    mobile: true,
    async connect() {
      const [client, host] = createMemoryCarrierPair();
      const [session, server] = await Promise.all([
        openLocalSession(client, "initiator"),
        openLocalSession(host, "responder"),
      ]);
      servers.push(server);
      server.onStream((stream) => {
        void (async () => {
          const { path } = metadata.parse(decode(stream.options.metadata));
          for await (const bytes of stream.messages) {
            const body = decode(bytes);
            if (path === CHANNEL_PING_PATH) heartbeats.push(body);
            else requests.push(body);
          }
          const ping = path === CHANNEL_PING_PATH;
          await stream.send(encode({ status: ping ? 204 : 200, headers: {} }));
          if (ping) stream.close();
          else {
            const next =
              requests.length === 1
                ? JSON.stringify({ kind: "snapshot", cursor, value: { name: "Ready" } }) + "\n"
                : "";
            await stream.send(
              new TextEncoder().encode(
                next +
                  JSON.stringify({
                    kind: "caught-up",
                    cursor,
                  }) +
                  "\n",
              ),
            );
          }
        })().catch(() => stream.reset());
      });
      return { session };
    },
  });
  try {
    let state: TopicState<unknown> | undefined;
    manager.subscribe("computer", light, (next) => {
      state = next;
    });
    await expect.poll(() => state?.live).toBe(true);
    await expect.poll(() => heartbeats).toEqual([{ mobile: true }]);

    manager.setForeground(false);
    manager.setForeground(true);
    await expect.poll(() => heartbeats.length).toBe(2);
    expect(servers).toHaveLength(1);

    manager.setForeground(false);
    servers[0]?.close();
    await expect.poll(() => state?.live).toBe(false);
    expect(state?.cursor).toEqual(cursor);
    expect(servers).toHaveLength(1);

    manager.setForeground(true);
    await expect.poll(() => state?.live).toBe(true);
    expect(requests).toEqual([{ subscription: true }, { subscription: true, cursor }]);
    expect(servers).toHaveLength(2);
  } finally {
    manager.dispose();
  }
});

test("reconnect backoff starts quickly for ordinary restarts and resets once the channel is live again", async () => {
  vi.useFakeTimers();
  let attempts = 0;
  let server: Session | undefined;
  let failNext = 2;
  const manager = createChannelManager({
    async connect() {
      attempts++;
      if (failNext > 0) {
        failNext--;
        throw new Error("Host daemon restarting.");
      }
      const [client, host] = createMemoryCarrierPair();
      const [session, responder] = await Promise.all([
        openLocalSession(client, "initiator"),
        openLocalSession(host, "responder"),
      ]);
      server = responder;
      responder.onStream((stream) => {
        void (async () => {
          for await (const _ of stream.messages) {
            /* Consume request. */
          }
          await stream.send(encode({ status: 200, headers: {} }));
          await stream.send(
            new TextEncoder().encode(
              JSON.stringify({ kind: "snapshot", cursor, value: "Ready" }) +
                "\n" +
                JSON.stringify({ kind: "caught-up", cursor }) +
                "\n",
            ),
          );
        })().catch(() => stream.reset());
      });
      return { session, earlyAccepted: false };
    },
  });
  try {
    let status = "offline";
    manager.observe("computer", (next) => {
      status = next.status;
    });
    manager.subscribe("computer", topic, () => {});
    await vi.advanceTimersByTimeAsync(0);
    expect(attempts).toBe(1);
    // First retry fires at 150 ms.
    await vi.advanceTimersByTimeAsync(149);
    expect(attempts).toBe(1);
    await vi.advanceTimersByTimeAsync(1);
    expect(attempts).toBe(2);
    // Second retry fires at 300 ms and succeeds.
    await vi.advanceTimersByTimeAsync(299);
    expect(attempts).toBe(2);
    await vi.advanceTimersByTimeAsync(1);
    expect(attempts).toBe(3);
    await vi.advanceTimersByTimeAsync(0);
    expect(status).toBe("live");

    // After going live, a subsequent drop must reset backoff back to 150 ms rather than 600 ms.
    failNext = 0;
    server?.close();
    await vi.advanceTimersByTimeAsync(0);
    expect(status).toBe("offline");
    expect(attempts).toBe(3);
    await vi.advanceTimersByTimeAsync(149);
    expect(attempts).toBe(3);
    await vi.advanceTimersByTimeAsync(1);
    expect(attempts).toBe(4);
  } finally {
    vi.useRealTimers();
    manager.dispose();
  }
});

test("openRawStream sends caller metadata directly and exposes no pseudo-HTTP request methods", async () => {
  const seenMetadata: Uint8Array[] = [];
  let responder: Session | undefined;
  const rawMetadata = new Uint8Array([0x0a, 0x05, 0x70, 0x72, 0x6f, 0x74, 0x6f]);
  const manager = createChannelManager({
    async connect() {
      const [client, host] = createMemoryCarrierPair();
      const [session, server] = await Promise.all([
        openLocalSession(client, "initiator"),
        openLocalSession(host, "responder"),
      ]);
      responder = server;
      server.onStream((stream) => {
        seenMetadata.push(stream.options.metadata ?? new Uint8Array());
        void (async () => {
          for await (const frame of stream.messages) {
            await stream.send(frame);
          }
          stream.close();
        })().catch(() => stream.reset());
      });
      return { session, earlyAccepted: false };
    },
  });

  try {
    expect("request" in manager).toBe(false);
    expect("openRequest" in manager).toBe(false);
    expect("openUpgrade" in manager).toBe(false);
    expect("openStream" in manager).toBe(false);

    const raw = await manager.openRawStream("computer", {
      priority: "interactive-terminal",
      compressible: false,
      metadata: rawMetadata,
    });
    await raw.send(new Uint8Array([7, 1, 2, 3]));
    const rawIterator = raw.messages[Symbol.asyncIterator]();
    const echoedRaw = await rawIterator.next();
    expect(echoedRaw.done).toBe(false);
    expect(Array.from(echoedRaw.value ?? [])).toEqual([7, 1, 2, 3]);
    raw.close();

    expect(seenMetadata).toHaveLength(1);
    expect(Array.from(seenMetadata[0] ?? [])).toEqual(Array.from(rawMetadata));
  } finally {
    responder?.close();
    manager.dispose();
  }
});

test("a typed topic keeps one mux stream for every subscriber and ends it with the last one", async () => {
  const opened: string[] = [];
  const ended: string[] = [];
  let connects = 0;
  const manager = createChannelManager({
    async connect() {
      connects++;
      const [client, host] = createMemoryCarrierPair();
      const [session, server] = await Promise.all([
        openLocalSession(client, "initiator"),
        openLocalSession(host, "responder"),
      ]);
      server.onStream((stream) => {
        const name = new TextDecoder().decode(stream.options.metadata);
        opened.push(name);
        void stream.finished.then(() => ended.push(name));
        void stream.send(encode("Ready")).catch(() => stream.reset());
      });
      return { session, earlyAccepted: false };
    },
  });
  const method = { path: "/sigo.daemon.v1.LayoutService/WatchLayout" };
  const layoutTopic = (coreId: string): ChannelTopic<unknown> => ({
    key: topicKey(method, { coreId }),
    name: "layouts",
    async *open(session, _cursor, signal) {
      const stream = session.openStream({ priority: "metadata", metadata: encode(coreId) });
      signal.addEventListener("abort", () => stream.reset(), { once: true });
      for await (const message of stream.messages) {
        yield { kind: "snapshot", cursor, apply: () => decode(message) };
        yield { kind: "caught-up", cursor };
      }
    },
  });
  const first = layoutTopic("a");
  const other = layoutTopic("b");
  try {
    const live: string[] = [];
    const listen = (name: string) => (state: TopicState<unknown>) => {
      if (state.live) live.push(name);
    };
    const keepConnection = manager.observe("computer", () => {});
    const stops = ["tab 1", "tab 2", "tab 3"].map((name) =>
      manager.subscribe("computer", first, listen(name)),
    );
    const stopOther = manager.subscribe("computer", other, listen("other core"));
    await expect.poll(() => live.toSorted()).toEqual(["other core", "tab 1", "tab 2", "tab 3"]);
    expect(opened.toSorted()).toEqual(['"a"', '"b"']);
    stops[0]?.();
    stops[1]?.();
    expect(ended).toEqual([]);
    stops[2]?.();
    await expect.poll(() => ended).toEqual(['"a"']);
    expect(connects).toBe(1);
    stopOther();
    keepConnection();
  } finally {
    manager.dispose();
  }
});

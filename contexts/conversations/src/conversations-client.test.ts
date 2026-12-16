import { appendFile, mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import {
  createConversationsClient,
  type ConversationDisplayCache,
  type ConversationState,
  type ConversationsTransportEvents,
} from "./client.ts";
import { decodeConversationsRequest, decodeConversationsResponse } from "./contract.ts";
import { createConversationChannelSession } from "./server/conversation-channel-session.ts";
import { ConversationReplays } from "./server/conversation-replay.ts";

const SESSION = "11111111-2222-3333-4444-555555555555";
const REF = { environmentId: "env", coreId: "core", address: "t1" };
const user = (uuid: string, text: string) =>
  JSON.stringify({ type: "user", uuid, message: { role: "user", content: text } }) + "\n";

let home: string;
let transcript: string;
beforeEach(async () => {
  home = await mkdtemp(join(tmpdir(), "chat-client-"));
  await mkdir(join(home, "sessions"), { recursive: true });
  await mkdir(join(home, "projects", "-work"), { recursive: true });
  transcript = join(home, "projects", "-work", `${SESSION}.jsonl`);
  await writeFile(
    join(home, "sessions", "100.json"),
    JSON.stringify({ pid: 100, sessionId: SESSION }),
  );
  await writeFile(transcript, user("u1", "one"));
});
afterEach(() => rm(home, { recursive: true, force: true }));

/** Client wired to a real channel session through an in-memory transport. */
type Facts = { app: string | undefined; pid: number | undefined };

function connected(
  facts: Facts | (() => Facts | undefined) = { app: "claude-code", pid: 100 },
  send?: Parameters<typeof createConversationChannelSession>[0]["send"],
  saveImage?: Parameters<typeof createConversationChannelSession>[0]["saveImage"],
  stopTurn?: Parameters<typeof createConversationChannelSession>[0]["stop"],
  readScreen?: Parameters<typeof createConversationChannelSession>[0]["readScreen"],
) {
  const received: unknown[] = [];
  let opens = 0;
  const client = createConversationsClient({
    connect: (events: ConversationsTransportEvents) => {
      opens += 1;
      const session = createConversationChannelSession({
        claudeHome: home,
        notStartedPollMs: 20,
        resolveTerminal: async () => (typeof facts === "function" ? facts() : facts),
        send,
        saveImage,
        stop: stopTurn,
        readScreen,
        transport: {
          send: (text) => events.message(text),
          close: () => events.close(),
        },
      });
      queueMicrotask(() => events.open());
      return {
        send: (bytes) => {
          received.push(JSON.parse(new TextDecoder().decode(bytes)));
          session.receive(bytes);
        },
        close: () => session.close(),
      };
    },
    closeDelayMs: 20,
  });
  return { client, received, opens: () => opens };
}

describe("conversations client", () => {
  it("reports the same loading state each time before a terminal is watched, as React's store reads need", () => {
    const { client } = connected();
    expect(client.getState(REF)).toBe(client.getState(REF));
    client.dispose();
  });

  it("opens lazily, shows the latest entries, then merges appended ones without duplicates", async () => {
    const { client } = connected();
    const states: ConversationState[] = [];
    const stop = client.watch(REF, (state) => states.push(state));
    expect(states[0]).toEqual({ status: "loading" });
    await vi.waitFor(() => expect(client.getState(REF).status).toBe("open"));
    await appendFile(transcript, user("u2", "two") + user("u1", "dup"));
    await vi.waitFor(() => {
      const state = client.getState(REF);
      expect(state.status === "open" && state.entries.map(({ id }) => id)).toEqual(["u1", "u2"]);
    });
    stop();
    client.dispose();
  });

  it("resumes with an empty acknowledgment or only missing entries and snapshots after daemon restart", async () => {
    let replay = new ConversationReplays();
    let disconnect: (() => void) | undefined;
    const replies = vi.fn();
    const store = createConversationsClient({
      reconnectBaseDelayMs: 1,
      connect(events) {
        const session = createConversationChannelSession({
          claudeHome: home,
          resolveTerminal: async () => ({ app: "claude-code", pid: 100 }),
          replay: { streams: replay, scope: "device-enrollment" },
          transport: {
            send(text) {
              replies(JSON.parse(text));
              events.message(text);
            },
            close: events.close,
          },
        });
        disconnect = () => {
          session.close();
          events.close();
        };
        queueMicrotask(events.open);
        return { send: (bytes) => session.receive(bytes), close: () => session.close() };
      },
    });
    const stop = store.watch(REF, () => {});
    const opens = () =>
      replies.mock.calls.map(([reply]) => reply).filter((reply) => reply.op === "opened");
    try {
      await expect.poll(opens).toHaveLength(1);
      const initial = opens()[0];
      expect(initial).toMatchObject({ entries: [expect.objectContaining({ id: "u1" })] });

      disconnect?.();
      await expect.poll(opens).toHaveLength(2);
      expect(opens()[1]).toMatchObject({
        from: initial.cursor,
        cursor: initial.cursor,
        entries: [],
      });

      disconnect?.();
      await appendFile(transcript, user("u2", "two"));
      await expect.poll(opens).toHaveLength(3);
      expect(opens()[2]).toMatchObject({
        from: initial.cursor,
        entries: [expect.objectContaining({ id: "u2" })],
      });
      const applied = store.getState(REF);
      expect(applied.status === "open" && applied.entries.map((entry) => entry.id)).toEqual([
        "u1",
        "u2",
      ]);

      replay = new ConversationReplays();
      disconnect?.();
      await expect.poll(opens).toHaveLength(4);
      expect(opens()[3]).not.toHaveProperty("from");
      expect(opens()[3]).toMatchObject({
        entries: [expect.objectContaining({ id: "u1" }), expect.objectContaining({ id: "u2" })],
      });
    } finally {
      stop();
      store.dispose();
    }
  });

  it("applies a display cursor across cold observers without using the display base for interactive history", async () => {
    let replay = new ConversationReplays();
    let stored: Awaited<ReturnType<ConversationDisplayCache["read"]>>;
    const cache: ConversationDisplayCache = {
      read: async () => stored,
      save(value, cursor) {
        stored = { value, cursor };
      },
    };
    const replies = vi.fn();
    const sent = vi.fn();
    const output = () =>
      replies.mock.calls.map(([reply]) => reply).filter((reply) => reply.op === "display");
    async function visit(mode: "text" | "metadata" = "text") {
      const before = output().length;
      const client = createConversationsClient({
        connect(events) {
          const session = createConversationChannelSession({
            claudeHome: home,
            resolveTerminal: async () => ({ app: "claude-code", pid: 100 }),
            replay: { streams: replay, scope: "device-enrollment" },
            send: sent,
            transport: {
              send(text) {
                replies(decodeConversationsResponse(text));
                events.message(text);
              },
              close: events.close,
            },
          });
          queueMicrotask(events.open);
          return { send: (bytes) => session.receive(bytes), close: () => session.close() };
        },
      });
      const release = client.watch(REF, () => {}, { mode, cache });
      try {
        await expect.poll(output).toHaveLength(before + 1);
        await expect.poll(() => client.getState(REF).status).toBe("open");
        return client.getState(REF);
      } finally {
        release();
        client.dispose();
      }
    }

    await visit();
    expect(output()[0]).toMatchObject({
      value: { entries: [{ id: "u1", text: "one" }], count: 1 },
    });
    const originalCursor = stored?.cursor;
    await visit();
    expect(output()[1]).toMatchObject({
      from: originalCursor,
      cursor: originalCursor,
      value: { entries: [], count: 0 },
    });
    await appendFile(transcript, user("u2", "two"));
    const live = await visit();
    expect(output()[2]).toMatchObject({
      from: originalCursor,
      value: { entries: [{ id: "u2" }], count: 1 },
    });
    expect(stored?.value).toMatchObject({ entries: [{ id: "u1" }, { id: "u2" }], count: 2 });
    expect(live.status === "open" && live.entries.map(({ id }) => id)).toEqual(["u1", "u2"]);
    expect(sent).not.toHaveBeenCalled();

    replay = new ConversationReplays();
    await visit();
    expect(output()[3]).not.toHaveProperty("from");
    expect(output()[3]).toMatchObject({
      value: { entries: [{ id: "u1" }, { id: "u2" }], count: 2 },
    });

    stored = undefined;
    await visit("metadata");
    expect(output()[4]).toMatchObject({ value: { entries: [], count: 2 } });
    expect(JSON.stringify(stored)).not.toContain('"two"');
    expect(decodeConversationsRequest(JSON.stringify(output()[4]))).toBeUndefined();
  });

  it("publishes known settings with the first open state each time Chat is shown", async () => {
    const { client, received } = connected();
    let closes = 0;
    try {
      for (const effort of ["high", "low"]) {
        await appendFile(
          transcript,
          JSON.stringify({
            type: "assistant",
            uuid: effort,
            effort,
            message: {
              role: "assistant",
              model: "claude-opus-5-5",
              content: [{ type: "text", text: "done" }],
            },
          }) + "\n",
        );
        const states: ConversationState[] = [];
        const stop = client.watch(REF, (state) => states.push(state));
        await vi.waitFor(() => expect(client.getState(REF).status).toBe("open"));
        expect(states.find((state) => state.status === "open")).toMatchObject({
          config: [
            { id: "model", value: "opus" },
            { id: "effort", value: effort },
          ],
        });
        stop();
        // Wait out the close delay, so the next show opens the conversation again.
        closes += 1;
        await vi.waitFor(() =>
          expect(received.filter((frame) => (frame as { op: string }).op === "close")).toHaveLength(
            closes,
          ),
        );
      }
    } finally {
      client.dispose();
    }
  });

  it("pages earlier entries in front, one page at a time, until none are left", async () => {
    // Chat opens with the latest 200; five more are earlier.
    await writeFile(
      transcript,
      Array.from({ length: 205 }, (_, index) => user(`u${index}`, `message ${index}`)).join(""),
    );
    const { client, received } = connected();
    client.watch(REF, () => undefined);
    await vi.waitFor(() => expect(client.getState(REF)).toMatchObject({ older: "available" }));
    const opened = client.getState(REF);
    expect(opened.status === "open" && opened.entries[0]?.id).toBe("u5");
    client.loadOlder(REF);
    // Nothing earlier is left once the page is in, so a second call sends nothing.
    client.loadOlder(REF);
    await vi.waitFor(() => {
      const state = client.getState(REF);
      expect(state.status === "open" && state.entries.length).toBe(205);
    });
    const paged = client.getState(REF);
    expect(paged.status === "open" && paged.entries.slice(0, 6).map(({ id }) => id)).toEqual([
      "u0",
      "u1",
      "u2",
      "u3",
      "u4",
      "u5",
    ]);
    expect(paged).not.toHaveProperty("older");
    expect(received.filter((frame) => (frame as { op: string }).op === "older")).toHaveLength(1);
    client.dispose();
  });

  it("surfaces why a terminal has no Chat", async () => {
    const { client } = connected({ app: undefined, pid: 5 });
    client.watch(REF, () => undefined);
    await vi.waitFor(() =>
      expect(client.getState(REF)).toEqual({ status: "unavailable", reason: "not_agent_terminal" }),
    );
    client.dispose();
  });

  it("shows a conversation that has not started, then opens it once the agent writes its transcript", async () => {
    await rm(transcript);
    const { client } = connected();
    client.watch(REF, () => undefined);
    await vi.waitFor(() => expect(client.getState(REF)).toEqual({ status: "notStarted" }));
    await writeFile(transcript, user("u1", "first"));
    await vi.waitFor(() => expect(client.getState(REF).status).toBe("open"));
    client.dispose();
  });

  it("switches offered settings before the first message and replaces them on opening", async () => {
    const model = (value: string) => ({
      id: "model",
      name: "Model",
      value,
      choices: [{ value: "gpt-sol", name: "Sol" }],
    });
    let events: ConversationsTransportEvents;
    const receive = (frame: object) => events.message(JSON.stringify({ id: 1, ...frame }));
    const sent = vi.fn((bytes: Uint8Array) => decodeConversationsRequest(bytes));
    const client = createConversationsClient({
      connect: (next) => {
        events = next;
        next.open();
        return { send: sent, close: () => undefined };
      },
    });
    client.watch(REF, () => undefined);
    await vi.waitFor(() => expect(sent).toHaveBeenCalledOnce());
    receive({ op: "not_started" });
    await expect(client.setConfig(REF, "model", "gpt-sol")).resolves.toBe("not_open");
    expect(sent).toHaveBeenCalledOnce();
    receive({ op: "not_started", config: [model("Model")] });
    expect(client.getState(REF)).toEqual({ status: "notStarted", config: [model("Model")] });
    const changed = client.setConfig(REF, "model", "gpt-sol");
    expect(sent).toHaveLastReturnedWith({
      id: 1,
      op: "set_config",
      seq: 1,
      configId: "model",
      value: "gpt-sol",
    });
    receive({ op: "config", options: [model("gpt-sol")] });
    receive({ op: "config_set", seq: 1 });
    await expect(changed).resolves.toBe("set");
    expect(client.getState(REF)).toEqual({ status: "notStarted", config: [model("gpt-sol")] });
    receive({ op: "opened", conversationId: SESSION, entries: [] });
    expect(client.getState(REF)).toEqual({ status: "open", conversationId: SESSION, entries: [] });
    client.dispose();
  });

  it("opens a conversation again on retry after an error, and leaves other states alone", async () => {
    let known = false;
    const { client, received } = connected(() =>
      known ? { app: "claude-code", pid: 100 } : undefined,
    );
    client.watch(REF, () => undefined);
    await vi.waitFor(() =>
      expect(client.getState(REF)).toEqual({ status: "error", code: "terminal_not_found" }),
    );
    known = true;
    client.retry(REF);
    expect(client.getState(REF)).toEqual({ status: "loading" });
    await vi.waitFor(() => expect(client.getState(REF).status).toBe("open"));
    client.retry(REF);
    expect(received.filter((frame) => (frame as { op: string }).op === "open")).toHaveLength(2);
    client.dispose();
  });

  it("shares one open per terminal and closes it a while after the last watcher leaves", async () => {
    const { client, received, opens } = connected();
    const ops = (op: string) => received.filter((frame) => (frame as { op: string }).op === op);
    const stopA = client.watch(REF, () => undefined);
    const stopB = client.watch(REF, () => undefined);
    await vi.waitFor(() => expect(client.getState(REF).status).toBe("open"));
    expect(ops("open")).toHaveLength(1);
    expect(opens()).toBe(1);
    stopA();
    stopB();
    // A pane that comes back within the delay gets the open conversation at once, without a second open.
    const seen: string[] = [];
    const stopC = client.watch(REF, (state) => seen.push(state.status));
    expect(seen).toEqual(["open"]);
    stopC();
    expect(ops("open")).toHaveLength(1);
    expect(ops("close")).toHaveLength(0);
    await vi.waitFor(() => expect(ops("close")).toHaveLength(1));
    client.dispose();
  });

  it("closes every watched conversation when the channel ends", async () => {
    const onEnd = vi.fn();
    const events: { current?: ConversationsTransportEvents } = {};
    const client = createConversationsClient({
      onEnd,
      connect: (next) => {
        events.current = next;
        queueMicrotask(() => next.open());
        return { send: () => undefined, close: () => undefined };
      },
    });
    client.watch(REF, () => undefined);
    await vi.waitFor(() => expect(events.current).toBeDefined());
    events.current!.message(JSON.stringify({ id: 0, op: "end", reason: "access_revoked" }));
    expect(client.getState(REF)).toEqual({ status: "closed", reason: "access_revoked" });
    expect(onEnd).toHaveBeenCalledWith("access_revoked");
    // An invalid frame is a protocol error, never ignored.
    const other = createConversationsClient({
      connect: (next) => {
        events.current = next;
        queueMicrotask(() => next.open());
        return { send: () => undefined, close: () => undefined };
      },
    });
    other.watch(REF, () => undefined);
    await vi.waitFor(() => expect(events.current).toBeDefined());
    events.current!.message("not json");
    expect(other.getState(REF)).toEqual({ status: "closed", reason: "protocol_error" });
  });

  it("settles a request an older Host daemon does not know, and skips messages from a newer one", async () => {
    const events: { current?: ConversationsTransportEvents } = {};
    const client = createConversationsClient({
      connect: (next) => {
        events.current = next;
        queueMicrotask(() => next.open());
        return {
          send: (bytes) => {
            const frame = JSON.parse(new TextDecoder().decode(bytes)) as {
              id: number;
              op: string;
              seq?: number;
            };
            if (frame.op === "open") {
              next.message(
                JSON.stringify({ id: frame.id, op: "opened", conversationId: "c1", entries: [] }),
              );
            } else {
              next.message(JSON.stringify({ id: frame.id, op: "unsupported", seq: frame.seq }));
            }
          },
          close: () => undefined,
        };
      },
    });
    const stop = client.watch(REF, () => undefined);
    await vi.waitFor(() => expect(client.getState(REF).status).toBe("open"));
    await expect(client.commands(REF)).resolves.toEqual([]);
    await expect(client.suggestion(REF)).resolves.toBeUndefined();
    await expect(
      client.uploadImage(REF, { type: "image/png", bytes: new Uint8Array([1]) }),
    ).resolves.toBe("unavailable");
    await expect(client.stop(REF)).resolves.toBe("unavailable");
    await expect(client.setConfig(REF, "mode", "plan")).resolves.toBe("unavailable");
    events.current!.message(JSON.stringify({ id: 1, op: "from_the_future", anything: [1] }));
    expect(client.getState(REF).status).toBe("open");
    stop();
  });

  it("keeps that a conversation takes no images, through pages of earlier entries", async () => {
    const client = createConversationsClient({
      connect: (next) => {
        queueMicrotask(() => next.open());
        return {
          send: (bytes) => {
            const frame = JSON.parse(new TextDecoder().decode(bytes)) as {
              id: number;
              op: string;
              seq?: number;
            };
            const reply =
              frame.op === "open"
                ? { op: "opened", conversationId: "c1", entries: [], more: true, images: false }
                : { op: "older", seq: frame.seq, entries: [] };
            next.message(JSON.stringify({ id: frame.id, ...reply }));
          },
          close: () => undefined,
        };
      },
    });
    const stop = client.watch(REF, () => undefined);
    await vi.waitFor(() => expect(client.getState(REF)).toMatchObject({ images: false }));
    client.loadOlder(REF);
    await vi.waitFor(() => expect(client.getState(REF)).not.toHaveProperty("older"));
    expect(client.getState(REF)).toMatchObject({ status: "open", images: false });
    stop();
  });

  it("shows the agent's settings, keeps them through pages, and switches one (SIGO-512)", async () => {
    const option = (value: string) => ({
      id: "mode",
      name: "Mode",
      value,
      choices: [
        { value: "default", name: "Default" },
        { value: "plan", name: "Plan" },
      ],
    });
    const client = createConversationsClient({
      closeDelayMs: 1,
      connect: (next) => {
        queueMicrotask(() => next.open());
        return {
          send: (bytes) => {
            const frame = JSON.parse(new TextDecoder().decode(bytes)) as {
              id: number;
              op: string;
              seq?: number;
              value?: string;
            };
            const reply = (message: object) =>
              next.message(JSON.stringify({ id: frame.id, ...message }));
            if (frame.op === "open") {
              reply({ op: "opened", conversationId: "c1", entries: [], more: true });
              reply({ op: "config", options: [option("default")] });
            } else if (frame.op === "older") {
              reply({ op: "older", seq: frame.seq, entries: [] });
            } else if (frame.value === "plan") {
              reply({ op: "config", options: [option("plan")] });
              reply({ op: "config_set", seq: frame.seq });
            } else {
              reply({ op: "config_failed", seq: frame.seq, reason: "failed" });
            }
          },
          close: () => undefined,
        };
      },
    });
    const stop = client.watch(REF, () => undefined);
    await vi.waitFor(() =>
      expect(client.getState(REF)).toMatchObject({ config: [option("default")] }),
    );
    client.loadOlder(REF);
    await vi.waitFor(() => expect(client.getState(REF)).not.toHaveProperty("older"));
    expect(client.getState(REF)).toMatchObject({ config: [option("default")] });
    await expect(client.setConfig(REF, "mode", "plan")).resolves.toBe("set");
    expect(client.getState(REF)).toMatchObject({ config: [option("plan")] });
    await expect(client.setConfig(REF, "mode", "auto")).resolves.toBe("failed");
    stop();
    await vi.waitFor(() => expect(client.getState(REF).status).toBe("loading"));
    await expect(client.setConfig(REF, "mode", "plan")).resolves.toBe("not_open");
  });

  it("reloads and reopens every watched conversation after the channel drops", async () => {
    const connections: ConversationsTransportEvents[] = [];
    const sent: { op: string; id: number }[][] = [];
    const client = createConversationsClient({
      reconnectBaseDelayMs: 1,
      connect: (events) => {
        connections.push(events);
        const frames: { op: string; id: number }[] = [];
        sent.push(frames);
        queueMicrotask(() => events.open());
        return {
          send: (bytes) => frames.push(JSON.parse(new TextDecoder().decode(bytes))),
          close: () => undefined,
        };
      },
    });
    const states: ConversationState["status"][] = [];
    client.watch(REF, (state) => states.push(state.status));
    await vi.waitFor(() => expect(sent[0]).toHaveLength(1));
    connections[0].message(
      JSON.stringify({ id: sent[0][0].id, op: "opened", conversationId: SESSION, entries: [] }),
    );
    expect(client.getState(REF).status).toBe("open");

    // Host daemon restarts: the transport closes, the view reloads, and a new connection reopens the conversation.
    connections[0].close();
    expect(client.getState(REF).status).toBe("loading");
    await vi.waitFor(() => expect(sent[1]).toHaveLength(1));
    const reopened = sent[1][0];
    expect(reopened.op).toBe("open");
    connections[1].message(
      JSON.stringify({ id: reopened.id, op: "opened", conversationId: SESSION, entries: [] }),
    );
    expect(states).toEqual(["loading", "open", "loading", "open"]);

    // A shutdown end reconnects too; only lost access or a protocol error closes for good.
    connections[1].message(JSON.stringify({ id: 0, op: "end", reason: "shutdown" }));
    expect(client.getState(REF).status).toBe("loading");
    await vi.waitFor(() => expect(sent[2]).toHaveLength(1));

    // A disconnect between the two opening frames must discard the partial conversation.
    connections[2].message(
      JSON.stringify({
        id: sent[2][0].id,
        op: "opened",
        conversationId: SESSION,
        entries: [],
        configFollows: true,
      }),
    );
    expect(client.getState(REF).status).toBe("loading");
    connections[2].close();
    await vi.waitFor(() => expect(sent[3]).toHaveLength(1));
    connections[3].message(JSON.stringify({ id: sent[3][0].id, op: "config", options: [] }));
    expect(client.getState(REF).status).toBe("loading");
    client.dispose();
    expect(client.getState(REF).status).toBe("closed");
  });

  it("retries when opening the transport throws synchronously", async () => {
    let attempts = 0;
    const client = createConversationsClient({
      reconnectBaseDelayMs: 1,
      connect: (events) => {
        attempts += 1;
        if (attempts === 1) throw new Error("Desktop link unavailable");
        queueMicrotask(() => events.open());
        return { send: () => undefined, close: () => undefined };
      },
    });
    client.watch(REF, () => undefined);
    await vi.waitFor(() => expect(attempts).toBe(2));
    expect(client.getState(REF).status).toBe("loading");
    client.dispose();
  });

  it("sends a message to an open conversation and resolves with its own reply", async () => {
    const typed: string[] = [];
    const { client } = connected(undefined, async (_reference, text) => {
      typed.push(text);
      return text === "wait" ? "blocked" : "sent";
    });
    const stop = client.watch(REF, () => undefined);
    await vi.waitFor(() => expect(client.getState(REF).status).toBe("open"));
    await expect(
      Promise.all([client.send(REF, "first"), client.send(REF, "wait")]),
    ).resolves.toEqual(["sent", "blocked"]);
    expect(typed).toEqual(["first", "wait"]);
    stop();
  });

  it("refuses to send before Chat opens, and answers unknown when the channel drops mid-send", async () => {
    let release: () => void = () => undefined;
    const { client } = connected(
      undefined,
      () => new Promise((resolve) => (release = () => resolve("sent"))),
    );
    await expect(client.send(REF, "early")).resolves.toBe("not_open");
    const stop = client.watch(REF, () => undefined);
    await vi.waitFor(() => expect(client.getState(REF).status).toBe("open"));
    const inFlight = client.send(REF, "hello");
    client.dispose();
    await expect(inFlight).resolves.toBe("unknown");
    release();
    stop();
  });

  it("stops the agent's turn, refuses before Chat opens, and answers unknown when the channel drops (SIGO-511)", async () => {
    let release: () => void = () => undefined;
    const outcomes: Promise<"stopped" | "not_stopped">[] = [
      Promise.resolve("not_stopped"),
      new Promise((resolve) => (release = () => resolve("stopped"))),
    ];
    const { client } = connected(undefined, undefined, undefined, () => outcomes.shift()!);
    await expect(client.stop(REF)).resolves.toBe("not_open");
    const stop = client.watch(REF, () => undefined);
    await vi.waitFor(() => expect(client.getState(REF).status).toBe("open"));
    await expect(client.stop(REF)).resolves.toBe("not_stopped");
    const inFlight = client.stop(REF);
    client.dispose();
    await expect(inFlight).resolves.toBe("unknown");
    release();
    stop();
  });

  it("uploads an image in 32 KiB slices and resolves with the saved path", async () => {
    const saved: Buffer[] = [];
    const { client, received } = connected(
      undefined,
      undefined,
      async (_reference, _type, bytes) => {
        saved.push(bytes);
        return { path: "'/tmp/sigo-chat.png'" };
      },
    );
    const stop = client.watch(REF, () => undefined);
    await vi.waitFor(() => expect(client.getState(REF).status).toBe("open"));
    const bytes = Uint8Array.from({ length: 40_000 }, (_, index) => index % 251);
    await expect(client.uploadImage(REF, { type: "image/png", bytes })).resolves.toEqual({
      path: "'/tmp/sigo-chat.png'",
    });
    expect(saved[0]?.equals(Buffer.from(bytes))).toBe(true);
    const slices = received.filter(
      (frame): frame is { offset: number; last?: true } =>
        (frame as { op?: string }).op === "image",
    );
    expect(slices.map(({ offset, last }) => [offset, last ?? false])).toEqual([
      [0, false],
      [32 * 1024, true],
    ]);
    stop();
  });

  it("refuses an image before Chat opens, and cancels one the user removed", async () => {
    const { client, received } = connected(undefined, undefined, async () => ({ path: "x" }));
    const bytes = new Uint8Array([1, 2, 3]);
    await expect(client.uploadImage(REF, { type: "image/png", bytes })).resolves.toBe("not_open");
    const stop = client.watch(REF, () => undefined);
    await vi.waitFor(() => expect(client.getState(REF).status).toBe("open"));
    const removed = new AbortController();
    const upload = client.uploadImage(REF, { type: "image/png", bytes }, removed.signal);
    removed.abort();
    await expect(upload).resolves.toBe("failed");
    expect(received).toContainEqual(expect.objectContaining({ op: "image_cancel" }));
    stop();
  });

  it("lists the agent's slash commands once Chat is open, and none before", async () => {
    const { client } = connected();
    await expect(client.commands(REF)).resolves.toEqual([]);
    const stop = client.watch(REF, () => undefined);
    await vi.waitFor(() => expect(client.getState(REF).status).toBe("open"));
    const commands = await client.commands(REF);
    expect(commands[0]).toEqual({ name: "clear", description: "Start a new conversation" });
    stop();
  });

  it("asks for the agent's suggestion once Chat is open, and gets none before (decision 0127)", async () => {
    const rule = "─".repeat(40);
    const { client } = connected(undefined, undefined, undefined, undefined, async () =>
      [rule, "❯ commit it", rule].join("\n"),
    );
    await expect(client.suggestion(REF)).resolves.toBeUndefined();
    const stop = client.watch(REF, () => undefined);
    await vi.waitFor(() => expect(client.getState(REF).status).toBe("open"));
    await expect(client.suggestion(REF)).resolves.toBe("commit it");
    stop();
  });
});

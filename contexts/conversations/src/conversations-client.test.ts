import { describe, expect, it, vi } from "vitest";

import type { ConversationSendOutcome, ConversationState } from "./client.ts";
import {
  decodeConversationsRequest,
  type ConversationCommand,
  type ConversationConfigOption,
  type ConversationEntry,
  type ConversationStopFailure,
  type ConversationsRequest,
  type ConversationsResponse,
} from "./contract.ts";
import {
  createJsonConversationsClient as createConversationsClient,
  type JsonChannelEvents as ConversationsTransportEvents,
} from "./conversations-json-client.ts";

const SESSION = "11111111-2222-3333-4444-555555555555";
const REF = { environmentId: "env", coreId: "core", terminalId: "t1" };
const userEntry = (id: string, text: string): ConversationEntry => ({ id, kind: "user", text });

interface MockPeerOptions {
  readonly open?: (
    req: Extract<ConversationsRequest, { op: "open" }>,
    send: (frame: ConversationsResponse) => void,
  ) => void;
  readonly send?: (
    text: string,
    options?: { readonly replaceDraft?: boolean | undefined },
  ) => Promise<ConversationSendOutcome>;
  readonly stop?: () => Promise<"stopped" | ConversationStopFailure>;
  readonly saveImage?: (bytes: Uint8Array) => Promise<{ path: string }>;
  readonly commands?: readonly ConversationCommand[];
  readonly suggestion?: () => Promise<string | undefined>;
  readonly older?: (id: number, seq: number, send: (frame: ConversationsResponse) => void) => void;
}

/** Client wired to an in-memory protocol responder through the injected ConversationsTransport. */
function connected(options: MockPeerOptions = {}) {
  const received: ConversationsRequest[] = [];
  const activeEvents: ConversationsTransportEvents[] = [];
  let opens = 0;
  const uploadChunks = new Map<string, Uint8Array[]>();

  const sendFrame = (events: ConversationsTransportEvents, frame: ConversationsResponse) => {
    events.message(JSON.stringify(frame));
  };

  const client = createConversationsClient({
    connect: (events: ConversationsTransportEvents) => {
      opens += 1;
      activeEvents.push(events);
      queueMicrotask(() => events.open());
      return {
        send: (bytes) => {
          const req = decodeConversationsRequest(bytes);
          if (!req) return;
          received.push(req);
          const reply = (frame: ConversationsResponse) =>
            queueMicrotask(() => sendFrame(events, frame));
          switch (req.op) {
            case "open": {
              if (options.open) {
                options.open(req, reply);
              } else {
                reply({
                  id: req.id,
                  op: "opened",
                  conversationId: SESSION,
                  entries: [userEntry("u1", "one")],
                });
              }
              break;
            }
            case "older": {
              options.older?.(req.id, req.seq, reply);
              break;
            }
            case "send": {
              const run = options.send ?? (async () => "sent" as const);
              void run(req.text, { replaceDraft: req.replaceDraft }).then((outcome) =>
                reply(
                  outcome === "sent"
                    ? { id: req.id, op: "sent", seq: req.seq }
                    : typeof outcome === "string"
                      ? { id: req.id, op: "send_failed", seq: req.seq, reason: outcome }
                      : {
                          id: req.id,
                          op: "send_failed",
                          seq: req.seq,
                          reason: outcome.reason,
                          draft: outcome.draft,
                        },
                ),
              );
              break;
            }
            case "stop": {
              const run = options.stop ?? (async () => "stopped" as const);
              void run().then((outcome) =>
                reply(
                  outcome === "stopped"
                    ? { id: req.id, op: "stopped", seq: req.seq }
                    : { id: req.id, op: "stop_failed", seq: req.seq, reason: outcome },
                ),
              );
              break;
            }
            case "image": {
              const key = `${req.id}:${req.seq}`;
              const list = uploadChunks.get(key) ?? [];
              list.push(Buffer.from(req.data, "base64"));
              uploadChunks.set(key, list);
              if (req.last) {
                uploadChunks.delete(key);
                const merged = Buffer.concat(list);
                const save = options.saveImage ?? (async () => ({ path: "'/tmp/sigo-chat.png'" }));
                void save(merged).then((saved) =>
                  reply({ id: req.id, op: "image_saved", seq: req.seq, path: saved.path }),
                );
              }
              break;
            }
            case "image_cancel": {
              uploadChunks.delete(`${req.id}:${req.seq}`);
              break;
            }
            case "commands": {
              reply({
                id: req.id,
                op: "commands",
                seq: req.seq,
                commands: [...(options.commands ?? [])],
              });
              break;
            }
            case "suggestion": {
              const read = options.suggestion ?? (async () => undefined);
              void read().then((text) =>
                reply({
                  id: req.id,
                  op: "suggestion",
                  seq: req.seq,
                  ...(text !== undefined && { text }),
                }),
              );
              break;
            }
            default:
              break;
          }
        },
        close: () => undefined,
      };
    },
    closeDelayMs: 20,
  });

  const emit = (frame: ConversationsResponse) => {
    const current = activeEvents.at(-1);
    if (current) sendFrame(current, frame);
  };

  return { client, received, emit, opens: () => opens };
}

describe("conversations client", () => {
  it("reports the same loading state each time before a terminal is watched, as React's store reads need", () => {
    const { client } = connected();
    expect(client.getState(REF)).toBe(client.getState(REF));
    client.dispose();
  });

  it("opens lazily, shows the latest entries, then merges appended ones without duplicates", async () => {
    const { client, emit } = connected();
    const states: ConversationState[] = [];
    const stop = client.watch(REF, (state) => states.push(state));
    expect(states[0]).toEqual({ status: "loading" });
    await vi.waitFor(() => expect(client.getState(REF).status).toBe("open"));
    emit({
      id: 1,
      op: "entries",
      entries: [userEntry("u2", "two"), userEntry("u1", "dup")],
    });
    await vi.waitFor(() => {
      const state = client.getState(REF);
      expect(state.status === "open" && state.entries.map(({ id }) => id)).toEqual(["u1", "u2"]);
    });
    stop();
    client.dispose();
  });

  it("publishes known settings with the first open state each time Chat is shown", async () => {
    let effort = "high";
    const config = (): ConversationConfigOption[] => [
      { id: "model", name: "Model", value: "opus", choices: [{ value: "opus", name: "Opus" }] },
      {
        id: "effort",
        name: "Effort",
        value: effort,
        choices: [
          { value: "high", name: "High" },
          { value: "low", name: "Low" },
        ],
      },
    ];
    const { client, received } = connected({
      open(req, reply) {
        reply({
          id: req.id,
          op: "opened",
          conversationId: SESSION,
          entries: [userEntry("u1", "one")],
          configFollows: true,
        });
        reply({ id: req.id, op: "config", options: config() });
      },
    });
    let closes = 0;
    try {
      for (const nextEffort of ["high", "low"]) {
        effort = nextEffort;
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
          expect(received.filter((frame) => frame.op === "close")).toHaveLength(closes),
        );
      }
    } finally {
      client.dispose();
    }
  });

  it("pages earlier entries in front, one page at a time, until none are left", async () => {
    const all = Array.from({ length: 205 }, (_, index) =>
      userEntry(`u${index}`, `message ${index}`),
    );
    const { client, received } = connected({
      open(req, reply) {
        reply({
          id: req.id,
          op: "opened",
          conversationId: SESSION,
          entries: all.slice(5),
          more: true,
        });
      },
      older(id, seq, reply) {
        reply({ id, op: "older", seq, entries: all.slice(0, 5) });
      },
    });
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
    expect(received.filter((frame) => frame.op === "older")).toHaveLength(1);
    client.dispose();
  });

  it("surfaces why a terminal has no Chat", async () => {
    const { client } = connected({
      open(req, reply) {
        reply({ id: req.id, op: "unavailable", reason: "not_agent_terminal" });
      },
    });
    client.watch(REF, () => undefined);
    await vi.waitFor(() =>
      expect(client.getState(REF)).toEqual({ status: "unavailable", reason: "not_agent_terminal" }),
    );
    client.dispose();
  });

  it("shows a conversation that has not started, then opens it once the agent writes its transcript", async () => {
    const { client, emit } = connected({
      open(req, reply) {
        reply({ id: req.id, op: "not_started" });
      },
    });
    client.watch(REF, () => undefined);
    await vi.waitFor(() => expect(client.getState(REF)).toEqual({ status: "notStarted" }));
    emit({
      id: 1,
      op: "opened",
      conversationId: SESSION,
      entries: [userEntry("u1", "first")],
    });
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
    const { client, received } = connected({
      open(req, reply) {
        if (!known) {
          reply({ id: req.id, op: "error", code: "terminal_not_found" });
        } else {
          reply({
            id: req.id,
            op: "opened",
            conversationId: SESSION,
            entries: [userEntry("u1", "one")],
          });
        }
      },
    });
    client.watch(REF, () => undefined);
    await vi.waitFor(() =>
      expect(client.getState(REF)).toEqual({ status: "error", code: "terminal_not_found" }),
    );
    known = true;
    client.retry(REF);
    expect(client.getState(REF)).toEqual({ status: "loading" });
    await vi.waitFor(() => expect(client.getState(REF).status).toBe("open"));
    client.retry(REF);
    expect(received.filter((frame) => frame.op === "open")).toHaveLength(2);
    client.dispose();
  });

  it("shares one open per terminal and closes it a while after the last watcher leaves", async () => {
    const { client, received, opens } = connected();
    const ops = (op: string) => received.filter((frame) => frame.op === op);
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

  it("reopens every watched conversation after the channel drops", async () => {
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

    // Host daemon restarts: the transport closes, the conversation stays readable, and a new connection reopens it.
    connections[0].close();
    expect(client.getState(REF).status).toBe("open");
    await vi.waitFor(() => expect(sent[1]).toHaveLength(1));
    const reopened = sent[1][0];
    expect(reopened.op).toBe("open");
    connections[1].message(
      JSON.stringify({ id: reopened.id, op: "opened", conversationId: SESSION, entries: [] }),
    );
    // The drop is told once: the conversation is open but offline until it opens again.
    expect(states).toEqual(["loading", "open", "open", "open"]);

    // A shutdown end reconnects too; only lost access or a protocol error closes for good.
    connections[1].message(JSON.stringify({ id: 0, op: "end", reason: "shutdown" }));
    expect(client.getState(REF).status).toBe("open");
    await vi.waitFor(() => expect(sent[2]).toHaveLength(1));

    // A disconnect between the two opening frames discards the partial conversation.
    connections[2].message(
      JSON.stringify({
        id: sent[2][0].id,
        op: "opened",
        conversationId: SESSION,
        entries: [],
        configFollows: true,
      }),
    );
    expect(client.getState(REF).status).toBe("open");
    connections[2].close();
    await vi.waitFor(() => expect(sent[3]).toHaveLength(1));
    connections[3].message(JSON.stringify({ id: sent[3][0].id, op: "config", options: [] }));
    expect(client.getState(REF).status).toBe("open");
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
    const { client } = connected({
      send: async (text) => {
        typed.push(text);
        return text === "wait" ? "blocked" : "sent";
      },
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
    const { client } = connected({
      send: () => new Promise((resolve) => (release = () => resolve("sent"))),
    });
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
    const { client } = connected({ stop: () => outcomes.shift()! });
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
    const saved: Uint8Array[] = [];
    const { client, received } = connected({
      saveImage: async (bytes) => {
        saved.push(bytes);
        return { path: "'/tmp/sigo-chat.png'" };
      },
    });
    const stop = client.watch(REF, () => undefined);
    await vi.waitFor(() => expect(client.getState(REF).status).toBe("open"));
    const bytes = Uint8Array.from({ length: 40_000 }, (_, index) => index % 251);
    await expect(client.uploadImage(REF, { type: "image/png", bytes })).resolves.toEqual({
      path: "'/tmp/sigo-chat.png'",
    });
    expect(Buffer.from(saved[0] ?? []).equals(Buffer.from(bytes))).toBe(true);
    const slices = received.filter(
      (frame): frame is Extract<ConversationsRequest, { op: "image" }> => frame.op === "image",
    );
    expect(slices.map(({ offset, last }) => [offset, last ?? false])).toEqual([
      [0, false],
      [32 * 1024, true],
    ]);
    stop();
  });

  it("refuses an image before Chat opens, and cancels one the user removed", async () => {
    const { client, received } = connected({ saveImage: async () => ({ path: "x" }) });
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
    const { client } = connected({
      commands: [{ name: "clear", description: "Start a new conversation" }],
    });
    await expect(client.commands(REF)).resolves.toEqual([]);
    const stop = client.watch(REF, () => undefined);
    await vi.waitFor(() => expect(client.getState(REF).status).toBe("open"));
    const commands = await client.commands(REF);
    expect(commands[0]).toEqual({ name: "clear", description: "Start a new conversation" });
    stop();
  });

  it("asks for the agent's suggestion once Chat is open, and gets none before (decision 0127)", async () => {
    const { client } = connected({ suggestion: async () => "commit it" });
    await expect(client.suggestion(REF)).resolves.toBeUndefined();
    const stop = client.watch(REF, () => undefined);
    await vi.waitFor(() => expect(client.getState(REF).status).toBe("open"));
    await expect(client.suggestion(REF)).resolves.toBe("commit it");
    stop();
  });

  it("tracks needs_terminal entry and clearance on open and notStarted without wiping entries", async () => {
    const events: { current?: ConversationsTransportEvents } = {};
    let subId = 0;
    const client = createConversationsClient({
      connect: (next) => {
        events.current = next;
        queueMicrotask(() => next.open());
        return {
          send: (bytes) => {
            const frame = JSON.parse(new TextDecoder().decode(bytes)) as {
              id: number;
              op: string;
            };
            if (frame.op === "open") {
              subId = frame.id;
              next.message(JSON.stringify({ id: frame.id, op: "not_started" }));
            }
          },
          close: () => undefined,
        };
      },
    });
    const stop = client.watch(REF, () => undefined);
    await vi.waitFor(() => expect(client.getState(REF)).toEqual({ status: "notStarted" }));

    // NeedsTerminal on notStarted.
    events.current!.message(
      JSON.stringify({ id: subId, op: "needs_terminal", active: true, reason: "trust_dialog" }),
    );
    expect(client.getState(REF)).toEqual({
      status: "notStarted",
      needsTerminal: { reason: "trust_dialog" },
    });

    // Clears on notStarted.
    events.current!.message(JSON.stringify({ id: subId, op: "needs_terminal", active: false }));
    expect(client.getState(REF)).toEqual({ status: "notStarted" });

    // Opens with an entry, then enters and exits needs_terminal while preserving entries.
    events.current!.message(
      JSON.stringify({
        id: subId,
        op: "opened",
        conversationId: SESSION,
        entries: [userEntry("u1", "keep me")],
      }),
    );
    events.current!.message(
      JSON.stringify({ id: subId, op: "needs_terminal", active: true, reason: "update_prompt" }),
    );
    expect(client.getState(REF)).toMatchObject({
      status: "open",
      conversationId: SESSION,
      entries: [expect.objectContaining({ id: "u1", text: "keep me" })],
      needsTerminal: { reason: "update_prompt" },
    });

    events.current!.message(JSON.stringify({ id: subId, op: "needs_terminal", active: false }));
    expect(client.getState(REF)).toEqual({
      status: "open",
      conversationId: SESSION,
      entries: [expect.objectContaining({ id: "u1", text: "keep me" })],
    });
    stop();
    client.dispose();
  });

  it("propagates has_draft with terminal draft text and sends replaceDraft when requested (SIGO-1037)", async () => {
    const { client, received } = connected({
      send: async (_text, options) =>
        options?.replaceDraft
          ? "sent"
          : { ok: false, reason: "has_draft", draft: "half typed in terminal" },
    });
    const stop = client.watch(REF, () => undefined);
    await vi.waitFor(() => expect(client.getState(REF).status).toBe("open"));

    await expect(client.send(REF, "from chat")).resolves.toEqual({
      ok: false,
      reason: "has_draft",
      draft: "half typed in terminal",
    });
    await expect(client.send(REF, "from chat", { replaceDraft: true })).resolves.toBe("sent");

    const sendFrames = received.filter((r) => r.op === "send");
    expect(sendFrames).toEqual([
      expect.objectContaining({ op: "send", text: "from chat" }),
      expect.objectContaining({ op: "send", text: "from chat", replaceDraft: true }),
    ]);
    expect(sendFrames[0]).not.toHaveProperty("replaceDraft");
    stop();
    client.dispose();
  });
});

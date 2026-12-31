import { AGENT_COMMAND_KIND, AGENT_COMMAND_SOURCE } from "@sigo/commands/agent";
import {
  ChatCommandKind,
  ChatCommandSource,
  ChatCommandsProblemReason,
  ChatRefusalCode,
  DaemonRpcError,
  StatusCode,
} from "@sigo/daemon-protocol";
import { createFakeRpcClient, type FakeRpcCall } from "@sigo/daemon-protocol/testing";
import { afterEach, beforeEach, expect, test, vi } from "vitest";

import { createChatClient } from "../client.ts";
import { type ChatTerminal, startsWork } from "./chat-terminal.ts";

const REF = { environmentId: "e1", coreId: "c1", terminalId: "t1" };

const idle = { phase: { case: "idle", value: {} } };
const you = (id: string, sendId = "") => ({
  id,
  kind: { case: "you", value: { text: id, sendId } },
});
const full = (
  rows: readonly object[] = [],
  status: object = idle,
  older = false,
  conversation = "k1",
) => ({
  update: {
    case: "full",
    value: { agent: "codex", agentName: "Codex", conversation, rows, status, older },
  },
});
const changed = (added: readonly object[], status?: object) => ({
  update: { case: "changed", value: { added, ...(status && { status }) } },
});

/** Updates the computer sends while the stream is open. */
function openStream(signal: AbortSignal | undefined) {
  const waiting: unknown[] = [];
  let wake = () => {};
  let broken: Error | undefined;
  return {
    send(update: unknown) {
      waiting.push(update);
      wake();
    },
    fail(error: Error) {
      broken = error;
      wake();
    },
    async *updates() {
      signal?.addEventListener("abort", () => wake());
      for (;;) {
        if (signal?.aborted) return;
        if (waiting.length > 0) yield waiting.shift();
        else if (broken) throw broken;
        else await new Promise<void>((resolve) => (wake = resolve));
      }
    },
  };
}

type Stream = ReturnType<typeof openStream>;

function connect(answer: (call: FakeRpcCall) => unknown = () => ({})) {
  const calls: FakeRpcCall[] = [];
  const watches: { readonly rows: unknown; readonly stream: Stream }[] = [];
  const lost = vi.fn<() => void>();
  let refuse: Error | undefined;
  const client = createChatClient({
    computer: () => "MacBook Pro",
    onAccessLost: lost,
    rpc: createFakeRpcClient(
      (call) => {
        calls.push(call);
        return answer(call);
      },
      (call) => {
        if (refuse) throw refuse;
        const stream = openStream(call.signal);
        watches.push({ rows: call.input["rows"], stream });
        return stream.updates();
      },
    ),
  });
  return {
    client,
    chat: client.terminal(REF),
    calls,
    watches,
    lost,
    refuseWith: (error: Error | undefined) => (refuse = error),
    last: () => {
      const watch = watches.at(-1);
      if (!watch) throw new Error("Nobody watches.");
      return watch.stream;
    },
  };
}

const settle = () => vi.advanceTimersByTimeAsync(0);
const rowsOf = (chat: ChatTerminal) => chat.store.getState().state?.rows.map(({ id }) => id);

beforeEach(() => void vi.useFakeTimers());
afterEach(() => void vi.useRealTimers());

test("everybody who shows a terminal shares one stream, which closes with the last one", async () => {
  const { chat, client, watches, last } = connect();
  const leave = chat.watch(0);
  await settle();
  last().send(full([you("m1")]));
  await settle();
  expect(client.terminal(REF)).toBe(chat);
  expect(chat.store.getState().connection).toBe("live");

  // More rows need another stream; fewer do not, and a view drawn again keeps the one it has.
  const leaveRows = chat.watch(100);
  leaveRows();
  const leaveAgain = chat.watch(100);
  chat.watch(30)();
  await settle();
  expect(watches.map(({ rows }) => rows)).toEqual([0, 100]);

  leave();
  leaveAgain();
  await settle();
  expect(chat.store.getState().connection).toBe("idle");
  // What it showed last stays for the next time.
  expect(rowsOf(chat)).toEqual(["m1"]);
});

test("a watch for the status only keeps the rows of its conversation", async () => {
  const { chat, last } = connect();
  const leave = chat.watch(100);
  await settle();
  last().send(full([you("m1")]));
  await settle();
  leave();
  await settle();

  chat.watch(0);
  await settle();
  last().send(full([], { phase: { case: "working", value: { line: "Reading" } } }, true));
  await settle();
  expect(rowsOf(chat)).toEqual(["m1"]);
  expect(chat.store.getState().state).toMatchObject({
    older: false,
    status: { phase: { case: "working" } },
  });

  last().send(full([], idle, true, "k2"));
  await settle();
  expect(chat.store.getState().state).toMatchObject({ conversation: "k2", rows: [], older: true });
});

test("a lost connection opens again by itself, and keeps the rows", async () => {
  const { chat, watches, last } = connect();
  chat.watch(100);
  await settle();
  last().send(full([you("m1")]));
  await settle();
  last().fail(new DaemonRpcError(StatusCode.UNAVAILABLE, "", "gone"));
  await settle();
  expect(chat.store.getState().connection).toBe("waiting");
  expect(rowsOf(chat)).toEqual(["m1"]);
  await vi.advanceTimersByTimeAsync(500);
  expect(watches).toHaveLength(2);
  last().send(full([you("m1"), you("m2")]));
  await settle();
  expect(chat.store.getState().connection).toBe("live");
  expect(rowsOf(chat)).toEqual(["m1", "m2"]);
});

test("a chat that did not load is tried again at once with retry", async () => {
  const { chat, watches, last, refuseWith } = connect();
  refuseWith(new DaemonRpcError(StatusCode.INTERNAL, "", "broken"));
  chat.watch(100);
  await settle();
  expect(chat.store.getState().connection).toBe("failed");
  refuseWith(undefined);
  chat.retry();
  await settle();
  expect(watches).toHaveLength(1);
  last().send(full());
  await settle();
  expect(chat.store.getState().connection).toBe("live");
});

test("a device that lost access is not asked again", async () => {
  const revoked = connect();
  revoked.refuseWith(new DaemonRpcError(StatusCode.PERMISSION_DENIED, "", "revoked"));
  revoked.chat.watch(100);
  await settle();
  revoked.refuseWith(undefined);
  await vi.advanceTimersByTimeAsync(60_000);
  expect(revoked.chat.store.getState().connection).toBe("ended");
  expect(revoked.lost).toHaveBeenCalledOnce();
  expect(revoked.watches).toEqual([]);
});

test("a sent message shows at once, and leaves when the conversation has it", async () => {
  const { chat, calls, last } = connect();
  chat.watch(100);
  await settle();
  last().send(full([you("m1")]));
  await settle();
  const first = chat.send({ text: "run the tests", images: ["/tmp/a.png"] });
  const second = chat.send({ text: "then push" });
  expect(chat.store.getState().sent.map(({ text }) => text)).toEqual([
    "run the tests",
    "then push",
  ]);
  expect(await first).toBeUndefined();
  expect(await second).toBeUndefined();
  const [firstId, secondId] = calls.map(({ input }) => String(input["sendId"]));
  expect(chat.store.getState().sent).toHaveLength(2);

  last().send(changed([you("m2", firstId)]));
  await settle();
  expect(chat.store.getState().sent.map(({ text }) => text)).toEqual(["then push"]);
  // A message that waits for the turn to end is shown by the status.
  last().send(
    changed([], { ...idle, queued: [{ id: "q1", text: "then push", sendId: secondId }] }),
  );
  await settle();
  expect(chat.store.getState().sent).toEqual([]);
});

test("work belongs to a message sent before it began, on the computer's clock", () => {
  const sent = { id: "m1", text: "Go", images: [], at: 1_000 };
  expect(startsWork(sent, undefined, 0)).toBe(true);
  expect(startsWork(sent, 1_200, 0)).toBe(true);
  expect(startsWork(sent, 900, 0)).toBe(false);
  // The computer is behind this device.
  expect(startsWork(sent, 900, -200)).toBe(true);
});

test("a command leaves no message behind", async () => {
  const { chat } = connect();
  await chat.send({ text: "/model" });
  expect(chat.store.getState().sent).toEqual([]);
});

test("a message that did not go in says why, and is not sent again", async () => {
  const refusal = { code: ChatRefusalCode.DRAFT, text: "The terminal has text.", draft: "old" };
  const refused = connect(() => ({ refusal }));
  expect(await refused.chat.send({ text: "hello" })).toMatchObject(refusal);
  expect(refused.chat.store.getState().sent).toEqual([]);
  // A view that opens later still finds why, until the message is changed.
  expect(refused.chat.store.getState().notSent).toMatchObject(refusal);
  refused.chat.setNotSent(undefined);
  expect(refused.chat.store.getState().notSent).toBeUndefined();

  const silent = connect(() => {
    throw new DaemonRpcError(StatusCode.UNAVAILABLE, "", "gone");
  });
  const unconfirmed = silent.chat.send({ text: "hello" });
  await settle();
  silent.last().send(full([]));
  await vi.advanceTimersByTimeAsync(10_000);
  expect(await unconfirmed).toMatchObject({
    code: ChatRefusalCode.NOT_CONFIRMED,
    text: "Not sent. MacBook Pro did not reply.",
  });
  expect(await silent.chat.stop()).toMatchObject({
    text: "Not stopped. MacBook Pro did not reply.",
  });
  expect(await silent.chat.readChoices("model")).toMatchObject({
    choices: [],
    refusal: { text: "MacBook Pro did not reply." },
  });
  await vi.advanceTimersByTimeAsync(60_000);
  expect(silent.calls.map(({ method }) => method)).toEqual(["Send", "Stop", "ReadChoices"]);
});

test("a message whose reply was lost is not given back when the conversation shows it", async () => {
  const { chat, calls, last } = connect(() => {
    throw new DaemonRpcError(StatusCode.UNAVAILABLE, "", "gone");
  });
  chat.watch(100);
  await settle();
  const arrived = chat.send({ text: "ship it" });
  last().fail(new DaemonRpcError(StatusCode.UNAVAILABLE, "", "gone"));
  await vi.advanceTimersByTimeAsync(500);
  last().send(full([you("m1", String(calls[0]?.input["sendId"]))]));
  await settle();
  expect(await arrived).toBeUndefined();
  expect(chat.store.getState().sent).toEqual([]);

  // The time to show up starts when updates arrive again.
  const missing = chat.send({ text: "and test it" });
  last().fail(new DaemonRpcError(StatusCode.UNAVAILABLE, "", "gone"));
  await vi.advanceTimersByTimeAsync(30_000);
  expect(chat.store.getState().sent).toHaveLength(1);
  last().send(full([]));
  await vi.advanceTimersByTimeAsync(9_000);
  expect(chat.store.getState().sent).toHaveLength(1);
  await vi.advanceTimersByTimeAsync(1_000);
  expect(await missing).toMatchObject({ code: ChatRefusalCode.NOT_CONFIRMED });
  expect(chat.store.getState().sent).toEqual([]);
});

test("a message whose reply was lost is still looked for after its page was left", async () => {
  const { chat, calls, last } = connect(() => {
    throw new DaemonRpcError(StatusCode.UNAVAILABLE, "", "gone");
  });
  const leave = chat.watch(100);
  await settle();
  const arrived = chat.send({ text: "ship it" });
  leave();
  await settle();
  last().send(full([you("m1", String(calls[0]?.input["sendId"]))]));
  await settle();
  expect(await arrived).toBeUndefined();
  expect(chat.store.getState().notSent).toBeUndefined();
  expect(chat.shown).toBe(false);
});

test("an answered request is marked at once, and comes back when the answer did not go in", async () => {
  let refusal: object | undefined;
  const { chat, calls } = connect(() => ({ refusal }));
  const answers = [
    { questionId: "q1", optionIds: ["a", "b"] },
    { questionId: "q2", text: "Blue" },
  ];
  const answered = chat.answer("r1", answers);
  expect(chat.store.getState().answeredHere).toBe("r1");
  expect(await answered).toBeUndefined();
  expect(chat.store.getState().answeredHere).toBe("r1");
  expect(calls[0]?.input).toMatchObject({ requestId: "r1", answers });

  refusal = { code: ChatRefusalCode.STALE, text: "It was answered elsewhere." };
  expect(await chat.answer("r2", answers)).toMatchObject(refusal);
  expect(chat.store.getState().answeredHere).toBeUndefined();
});

test("older rows go before the ones shown, and are read once at a time", async () => {
  const { chat, calls, last } = connect(() => ({ rows: [you("m0"), you("m1")], older: false }));
  chat.watch(100);
  await settle();
  last().send(full([you("m1"), you("m2")], idle, true));
  await settle();
  await Promise.all([chat.loadOlder(), chat.loadOlder()]);
  expect(calls.map(({ input }) => input)).toMatchObject([
    { conversation: "k1", before: "m1", rows: 100 },
  ]);
  expect(rowsOf(chat)).toEqual(["m0", "m1", "m2"]);
  // Nothing is older now.
  await chat.loadOlder();
  expect(calls).toHaveLength(1);
});

test("a list, no list, and why there is none are told apart", async () => {
  const design = { name: "/design", description: "Draw", kind: 2, source: 1 };
  const { FAILED, UNSUPPORTED } = ChatCommandsProblemReason;
  const read = async (reply: unknown) =>
    await connect(() => {
      if (reply instanceof Error) throw reply;
      return reply;
    }).chat.readCommands();

  expect(await read({ commands: [design] })).toMatchObject({
    status: "listed",
    commands: [design],
  });
  expect(await read({})).toEqual({ status: "listed", commands: [] });
  // An older Host daemon does not say what an entry is.
  expect(await read({ commands: [{ name: "/model" }] })).toMatchObject({
    status: "listed",
    commands: [{ name: "/model", hint: "", kind: 0, source: 0 }],
  });
  expect(await read({ problem: { reason: FAILED, text: "It took too long." } })).toEqual({
    status: "failed",
    reason: "It took too long.",
  });
  expect(await read({ problem: { reason: UNSUPPORTED, text: "Not here." } })).toEqual({
    status: "unsupported",
  });
  expect(await read(new DaemonRpcError(StatusCode.UNAVAILABLE, "gone"))).toEqual({
    status: "failed",
    reason: "MacBook Pro did not reply.",
  });
});

// The rules every client shares are in a package that knows no protocol, so their numbers are written there once more.
test("the shared rules for `/` have the numbers of the protocol", () => {
  const { UNSPECIFIED: _kind, ...kinds } = numbersOf(ChatCommandKind);
  const { UNSPECIFIED: _source, ...sources } = numbersOf(ChatCommandSource);
  expect(upper(AGENT_COMMAND_KIND)).toEqual(kinds);
  expect(upper(AGENT_COMMAND_SOURCE)).toEqual(sources);
});

const numbersOf = (values: object): Record<string, unknown> =>
  Object.fromEntries(Object.entries(values).filter(([, value]) => typeof value === "number"));
const upper = (values: object) =>
  Object.fromEntries(Object.entries(values).map(([name, value]) => [name.toUpperCase(), value]));

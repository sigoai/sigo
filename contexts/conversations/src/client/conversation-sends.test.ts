import { afterEach, beforeEach, expect, test, vi } from "vitest";

import type { ConversationEntry, ConversationsResponse } from "../contract.ts";
import type {
  ConversationsChannelEvents,
  ConversationsChannelRequest,
} from "./conversations-client-types.ts";
import { createConversationsStore, SEND_CONFIRM_MS } from "./conversations-client.ts";

// What happens to a message whose channel dropped before Host daemon answered: never a second delivery, and an answer
// from the reopened transcript when it has one.

const REF = { environmentId: "env", coreId: "core", terminalId: "t1" };
const user = (id: string, text: string): ConversationEntry => ({ id, kind: "user", text });

beforeEach(() => {
  vi.useFakeTimers();
});
afterEach(() => {
  vi.useRealTimers();
});

/** A client over hand-driven channels; `opened` answers the latest open request with a transcript. */
function harness() {
  const channels: {
    events: ConversationsChannelEvents;
    requests: ConversationsChannelRequest[];
  }[] = [];
  const client = createConversationsStore(
    (events) => {
      const requests: ConversationsChannelRequest[] = [];
      channels.push({ events, requests });
      return { send: (request) => requests.push(request), close: () => undefined };
    },
    { reconnectBaseDelayMs: 10, closeDelayMs: 60_000 },
  );
  const latest = () => {
    const channel = channels.at(-1);
    if (!channel) throw new Error("No channel is open.");
    return channel;
  };
  const answer = (response: ConversationsResponse) => latest().events.message(response);
  const openId = () => {
    const open = latest().requests.find(({ op }) => op === "open");
    if (!open) throw new Error("Nothing was opened.");
    return open.id;
  };
  return {
    client,
    answer,
    openId,
    opened: (entries: ConversationEntry[]) =>
      answer({ id: openId(), op: "opened", conversationId: "c1", entries }),
    drop: async () => {
      latest().events.close();
      await vi.advanceTimersByTimeAsync(10);
    },
    /** Every message typed into the terminal, over all channels. */
    typed: () =>
      channels.flatMap(({ requests }) =>
        requests.flatMap((request) => (request.op === "send" ? [request.text] : [])),
      ),
  };
}

/** The outcome so far, `pending` while there is none. */
async function outcomeOf(send: Promise<unknown>) {
  await vi.advanceTimersByTimeAsync(0);
  return Promise.race([send, Promise.resolve("pending")]);
}

test("a message the reopened transcript shows counts as sent, and is typed once", async () => {
  const { client, opened, drop, typed } = harness();
  client.watch(REF, () => undefined);
  opened([user("u1", "earlier")]);
  const send = client.send(REF, "ship it");
  await drop();
  expect(await outcomeOf(send)).toBe("pending");
  opened([user("u1", "earlier"), user("u2", "ship it")]);
  await expect(send).resolves.toBe("sent");
  expect(typed()).toEqual(["ship it"]);
  client.dispose();
});

test("a message the transcript records a moment after reopening still counts as sent", async () => {
  const { client, opened, answer, openId, drop } = harness();
  client.watch(REF, () => undefined);
  opened([user("u1", "earlier")]);
  const send = client.send(REF, "ship it");
  await drop();
  opened([user("u1", "earlier")]);
  expect(await outcomeOf(send)).toBe("pending");
  answer({ id: openId(), op: "entries", entries: [user("u2", "ship  it\n")] });
  await expect(send).resolves.toBe("sent");
  client.dispose();
});

test("a message the transcript does not show is unknown, and is not typed again", async () => {
  const { client, opened, drop, typed } = harness();
  client.watch(REF, () => undefined);
  // The same words sent before are not this message.
  opened([user("u1", "yes")]);
  const send = client.send(REF, "yes");
  await drop();
  opened([user("u1", "yes")]);
  await vi.advanceTimersByTimeAsync(SEND_CONFIRM_MS);
  await expect(send).resolves.toBe("unknown");
  expect(typed()).toEqual(["yes"]);
  client.dispose();
});

test("two equal messages need two records", async () => {
  const { client, opened, drop } = harness();
  client.watch(REF, () => undefined);
  opened([user("u1", "earlier")]);
  const first = client.send(REF, "yes");
  const second = client.send(REF, "yes");
  await drop();
  opened([user("u1", "earlier"), user("u2", "yes")]);
  await expect(first).resolves.toBe("sent");
  expect(await outcomeOf(second)).toBe("pending");
  await vi.advanceTimersByTimeAsync(SEND_CONFIRM_MS);
  await expect(second).resolves.toBe("unknown");
  client.dispose();
});

test("another drop while checking waits for the next reopening", async () => {
  const { client, opened, drop } = harness();
  client.watch(REF, () => undefined);
  opened([]);
  const send = client.send(REF, "ship it");
  await drop();
  opened([]);
  await drop();
  await vi.advanceTimersByTimeAsync(SEND_CONFIRM_MS * 2);
  expect(await outcomeOf(send)).toBe("pending");
  opened([user("u1", "ship it")]);
  await expect(send).resolves.toBe("sent");
  client.dispose();
});

test("the first message of a conversation is found once the conversation starts", async () => {
  const { client, answer, openId, opened, drop } = harness();
  client.watch(REF, () => undefined);
  answer({ id: openId(), op: "not_started" });
  const send = client.send(REF, "hello");
  await drop();
  answer({ id: openId(), op: "not_started" });
  expect(await outcomeOf(send)).toBe("pending");
  opened([user("u1", "hello")]);
  await expect(send).resolves.toBe("sent");
  client.dispose();
});

test("losing the conversation for good leaves the message unknown", async () => {
  const lost = harness();
  lost.client.watch(REF, () => undefined);
  lost.opened([]);
  const send = lost.client.send(REF, "ship it");
  await lost.drop();
  lost.answer({ id: lost.openId(), op: "unavailable", reason: "no_foreground_process" });
  await expect(send).resolves.toBe("unknown");

  const left = harness();
  const leave = left.client.watch(REF, () => undefined);
  left.opened([]);
  const unseen = left.client.send(REF, "ship it");
  await left.drop();
  leave();
  await vi.advanceTimersByTimeAsync(60_000);
  await expect(unseen).resolves.toBe("unknown");
  lost.client.dispose();
  left.client.dispose();
});

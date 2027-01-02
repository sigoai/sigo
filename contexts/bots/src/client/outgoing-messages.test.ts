import { DaemonRpcError, DOMAIN_CODES, StatusCode } from "@sigo/daemon-protocol";
import { expect, test, vi } from "vitest";

import { createOutgoingMessages, type OutgoingStorage } from "../client.ts";
import type { OutgoingMessage } from "../contract.ts";
import { notSentReason } from "./bots-errors.ts";

/** What two windows of one device share. */
function device() {
  let raw: string | null = null;
  const listeners = new Map<object, () => void>();
  const taken = new Set<string>();
  const mac = {
    full: false,
    raw: () => raw,
    put: (text: string) => void (raw = text),
    window(): OutgoingStorage {
      const self = {};
      const told = () => {
        for (const [who, listener] of listeners) if (who !== self) listener();
      };
      return {
        read: () => raw,
        write(text) {
          if (mac.full) throw new Error("QuotaExceededError");
          raw = text;
          told();
        },
        remove() {
          raw = null;
          told();
        },
        subscribe(listener) {
          listeners.set(self, listener);
          return () => listeners.delete(self);
        },
        async alone(name, work) {
          if (taken.has(name)) return false;
          taken.add(name);
          await work();
          taken.delete(name);
          return true;
        },
      };
    },
  };
  return mac;
}
const message = (operationId: string, more: Partial<OutgoingMessage> = {}): OutgoingMessage => ({
  operationId,
  conversationId: "main",
  opensConversation: false,
  text: "你好",
  attachments: [],
  afterSeq: 0,
  wantedAt: 1,
  progress: { state: "waiting" },
  ...more,
});
const ids = ({ store }: ReturnType<typeof createOutgoingMessages>) =>
  store.getState().messages.map(({ operationId }) => operationId);

test("a message outlives the window that wrote it, and goes once the computer has it", () => {
  const mac = device();
  const first = createOutgoingMessages(mac.window());
  first.add(message("a"));
  const reloaded = createOutgoingMessages(mac.window());
  expect(reloaded.store.getState().messages).toEqual([message("a")]);
  reloaded.arrived("a", { seq: 4, conversationId: "main" });
  expect(mac.raw()).toBeNull();
  expect(ids(first)).toEqual([]);
});

test("two windows do not overwrite what the other one writes", () => {
  const mac = device();
  const one = createOutgoingMessages(mac.window());
  const two = createOutgoingMessages(mac.window());
  one.add(message("a"));
  two.add(message("b"));
  one.failed("a", "refused");
  expect(ids(one)).toEqual(["a", "b"]);
  expect(two.store.getState().messages[0]?.progress).toEqual({ state: "not_sent", why: "refused" });
});

test("a device without room shows the message, says that it is not kept, and keeps it once there is room", () => {
  const mac = device();
  const outgoing = createOutgoingMessages(mac.window());
  outgoing.add(message("a"));
  mac.full = true;
  outgoing.add(message("b"));
  expect(ids(outgoing)).toEqual(["a", "b"]);
  expect([...outgoing.store.getState().unsaved]).toEqual(["b"]);
  // What another window writes does not take it away.
  mac.full = false;
  createOutgoingMessages(mac.window()).add(message("c"));
  expect(ids(outgoing)).toEqual(["a", "c", "b"]);
  outgoing.add(message("d"));
  expect(outgoing.store.getState().unsaved.size).toBe(0);
  expect(ids(createOutgoingMessages(mac.window()))).toEqual(["a", "c", "b", "d"]);
});

test("a message that arrived is over, also on a device that refuses to delete it", () => {
  const mac = device();
  const outgoing = createOutgoingMessages({
    ...mac.window(),
    remove() {
      throw new Error("Refused");
    },
  });
  outgoing.add(message("a"));
  outgoing.arrived("a", { seq: 1, conversationId: "main" });
  expect(mac.raw()).not.toBeNull();
  expect(outgoing.next("main")).toBeUndefined();
});

test("new words that there was no room for are not said to be kept", () => {
  const mac = device();
  const outgoing = createOutgoingMessages(mac.window());
  outgoing.add(message("a"));
  mac.full = true;
  expect(outgoing.want("a", 2, "Longer words")).toBe(true);
  expect(outgoing.store.getState().messages[0]?.text).toBe("Longer words");
  expect([...outgoing.store.getState().unsaved]).toEqual(["a"]);
});

test("a message is changed in its place, and canceled until its owner goes on", () => {
  const mac = device();
  const outgoing = createOutgoingMessages(mac.window());
  for (const id of ["a", "b", "c"]) outgoing.add(message(id));
  expect(outgoing.want("b", 9, "New words")).toBe(true);
  expect(outgoing.store.getState().messages[1]).toEqual(
    message("b", { text: "New words", wantedAt: 9 }),
  );
  expect(outgoing.cancel("a")).toBe(true);
  expect(outgoing.next("main")?.operationId).toBe("b");
  expect(outgoing.restore("a")).toBe(true);
  expect(outgoing.next("main")).toEqual(message("a"));
  outgoing.cancel("a");
  outgoing.settle("other");
  expect(ids(outgoing)).toEqual(["a", "b", "c"]);
  outgoing.settle("main");
  expect(ids(outgoing)).toEqual(["b", "c"]);
  expect(outgoing.restore("a")).toBe(false);
});

test("what was canceled does not come back with the next start", () => {
  const mac = device();
  const outgoing = createOutgoingMessages(mac.window());
  outgoing.add(message("a"));
  outgoing.cancel("a");
  expect(ids(createOutgoingMessages(mac.window()))).toEqual([]);
  expect(mac.raw()).toBeNull();
});

test("a message that may have arrived can neither be changed nor canceled", () => {
  const outgoing = createOutgoingMessages();
  outgoing.add(message("a", { progress: { state: "sending", since: 1 } }));
  outgoing.add(message("b", { progress: { state: "unsure" } }));
  for (const id of ["a", "b"]) {
    expect(outgoing.want(id, 2, "New words")).toBe(false);
    expect(outgoing.cancel(id)).toBe(false);
  }
});

test("while one window changes a message, no other one sends it or changes it", async () => {
  const mac = device();
  const one = createOutgoingMessages(mac.window());
  one.add(message("a"));
  one.add(message("b"));
  const two = createOutgoingMessages(mac.window());
  expect(await one.hold("a")).toBe(true);
  expect(one.next("main")).toBeUndefined();
  expect(await two.hold("a")).toBe(false);
  let sent = false;
  const send = async () => void (sent = true);
  expect(await two.alone("main", send)).toBe(false);
  one.release("a");
  await Promise.resolve();
  await new Promise((resolve) => setTimeout(resolve));
  expect(await two.alone("main", send)).toBe(true);
  expect(sent).toBe(true);
});

test("a message behind the one that is being sent can be changed, and does not go meanwhile", async () => {
  const outgoing = createOutgoingMessages();
  outgoing.add(message("a"));
  outgoing.add(message("b"));
  let answer = () => {};
  const sending = outgoing.alone("main", () => new Promise((resolve) => (answer = resolve)));
  outgoing.progress("a", { state: "sending", since: 1 });
  expect(await outgoing.hold("a")).toBe(false);
  expect(await outgoing.hold("b")).toBe(true);
  outgoing.arrived("a", { seq: 1, conversationId: "main" });
  answer();
  expect(outgoing.next("main")).toBeUndefined();
  outgoing.release("b");
  expect(await sending).toBe(true);
  expect(outgoing.next("main")?.operationId).toBe("b");
});

test("what was written before the message that is changed goes meanwhile", async () => {
  const mac = device();
  const outgoing = createOutgoingMessages(mac.window());
  outgoing.add(message("a"));
  outgoing.add(message("b"));
  expect(await outgoing.hold("b")).toBe(true);
  const seen: unknown[] = [];
  const send = async () => {
    seen.push(outgoing.next("main")?.operationId);
    outgoing.arrived("a", { seq: 1, conversationId: "main" });
    seen.push(outgoing.next("main"));
  };
  expect(await outgoing.alone("main", send)).toBe(true);
  expect(seen).toEqual(["a", undefined]);
  // The other windows stay out until the change is over.
  expect(await createOutgoingMessages(mac.window()).alone("main", send)).toBe(false);
});

/** A browser grants a lock and gets it back a moment later, never at once. */
function browserLocks(ms = 5) {
  const taken = new Set<string>();
  const later = () => new Promise((resolve) => setTimeout(resolve, ms));
  return async (name: string, work: () => Promise<void>) => {
    if (taken.has(name)) return later().then(() => false);
    taken.add(name);
    await later();
    await work();
    await later();
    taken.delete(name);
    return true;
  };
}

test("the next message can be changed right after another one of its conversation", async () => {
  const [mac, alone] = [device(), browserLocks()];
  const window = createOutgoingMessages({ ...mac.window(), alone });
  window.add(message("a"));
  window.add(message("b"));
  expect(await window.hold("a")).toBe(true);
  window.release("a");
  expect(await window.hold("b")).toBe(true);
});

test("a page that is left before the browser answered keeps nobody out", async () => {
  const [mac, alone] = [device(), browserLocks()];
  const window = createOutgoingMessages({ ...mac.window(), alone });
  window.add(message("a"));
  const held = window.hold("a");
  window.release("a");
  await held;
  const sent = vi.fn(async () => undefined);
  expect(await window.alone("main", sent)).toBe(true);
  expect(sent).toHaveBeenCalledOnce();
  const other = createOutgoingMessages({ ...mac.window(), alone });
  await vi.waitFor(async () => expect(await other.hold("a")).toBe(true));
});

test("the message that opened a conversation opens it for those after it", () => {
  const outgoing = createOutgoingMessages(device().window());
  const opened: string[] = [];
  const stop = outgoing.onOpened((id) => opened.push(id));
  for (const id of ["a", "b"])
    outgoing.add(message(id, { conversationId: "side_1", opensConversation: true }));
  outgoing.arrived("a", { seq: 1, conversationId: "side_1" });
  stop();
  expect(opened).toEqual(["side_1"]);
  expect(outgoing.store.getState().messages).toEqual([
    message("b", { conversationId: "side_1", afterSeq: 1 }),
  ]);
});

test("a device that may no longer keep them stores nothing more", () => {
  const mac = device();
  const outgoing = createOutgoingMessages(mac.window());
  outgoing.add(message("a"));
  outgoing.forget();
  outgoing.failed("a", "refused");
  outgoing.add(message("b"));
  expect(mac.raw()).toBeNull();
  expect(ids(outgoing)).toEqual([]);
});

test("what cannot be read is no message", () => {
  const mac = device();
  for (const raw of ["{", "[{}]", '"a"']) {
    mac.put(raw);
    expect(ids(createOutgoingMessages(mac.window()))).toEqual([]);
  }
});

test("only an answer of the computer says that it refused a message", () => {
  const refused = (status: StatusCode, code = "") =>
    notSentReason(new DaemonRpcError(status, code, ""));
  expect(notSentReason(new DOMException("", "TimeoutError"))).toBeUndefined();
  expect(refused(StatusCode.UNAVAILABLE)).toBeUndefined();
  expect(refused(StatusCode.DEADLINE_EXCEEDED)).toBeUndefined();
  expect(refused(StatusCode.INTERNAL)).toBe("refused");
  expect(refused(StatusCode.FAILED_PRECONDITION, DOMAIN_CODES.BOT_PAUSED)).toBe("bot_paused");
  expect(refused(StatusCode.NOT_FOUND, DOMAIN_CODES.ATTACHMENT_NOT_FOUND)).toBe("files_gone");
  expect(refused(StatusCode.NOT_FOUND, DOMAIN_CODES.BOT_NOT_FOUND)).toBe("bot_gone");
});

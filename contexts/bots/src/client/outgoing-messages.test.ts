import { DaemonRpcError, DOMAIN_CODES, StatusCode } from "@sigo/daemon-protocol";
import { expect, test } from "vitest";

import { createOutgoingMessages, type OutgoingStorage } from "../client.ts";
import type { OutgoingMessage } from "../contract.ts";
import { notSentReason } from "./bots-errors.ts";

/** What two windows of one device share. */
function device() {
  let raw: string | null = null;
  const listeners = new Map<object, () => void>();
  return {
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
      };
    },
  };
}
const message = (operationId: string): OutgoingMessage => ({
  operationId,
  conversationId: "main",
  opensConversation: false,
  text: "你好",
  attachments: [],
  afterSeq: 0,
  progress: { state: "sending", since: 1 },
});
const ids = (list: readonly OutgoingMessage[]) => list.map(({ operationId }) => operationId);

test("a message outlives the window that sent it, and goes once the computer has it", () => {
  const mac = device();
  const first = createOutgoingMessages(mac.window());
  first.add(message("a"));
  first.sending("a");
  const reloaded = createOutgoingMessages(mac.window());
  expect(reloaded.store.getState()).toMatchObject([
    { text: "你好", progress: { state: "sending" } },
  ]);
  // Nobody in the new window hears how that try ends.
  expect(first.isSending("a")).toBe(true);
  expect(reloaded.isSending("a")).toBe(false);
  reloaded.remove("a");
  expect(mac.raw()).toBeNull();
  expect(first.store.getState()).toEqual([]);
});

test("two windows do not overwrite what the other one sends", () => {
  const mac = device();
  const one = createOutgoingMessages(mac.window());
  const two = createOutgoingMessages(mac.window());
  one.add(message("a"));
  two.add(message("b"));
  one.failed("a", "refused");
  expect(ids(one.store.getState())).toEqual(["a", "b"]);
  expect(ids(two.store.getState())).toEqual(["a", "b"]);
  expect(two.store.getState()[0]?.progress).toEqual({ state: "not_sent", why: "refused" });
});

test("a device without room shows the message all the same", () => {
  const full: OutgoingStorage = {
    read: () => null,
    write: () => {
      throw new Error("QuotaExceededError");
    },
    remove: () => undefined,
  };
  const outgoing = createOutgoingMessages(full);
  outgoing.add(message("a"));
  expect(ids(outgoing.store.getState())).toEqual(["a"]);
});

test("a device that may no longer keep them stores nothing more", () => {
  const mac = device();
  const outgoing = createOutgoingMessages(mac.window());
  outgoing.add(message("a"));
  outgoing.forget();
  outgoing.failed("a", "no_reply");
  outgoing.add(message("b"));
  expect(mac.raw()).toBeNull();
  expect(outgoing.store.getState()).toEqual([]);
});

test("what cannot be read is no message", () => {
  const mac = device();
  for (const raw of ["{", "[{}]", '"a"']) {
    mac.put(raw);
    expect(createOutgoingMessages(mac.window()).store.getState()).toEqual([]);
  }
});

test("only an answer of the computer says that a message did not arrive", () => {
  const refused = (status: StatusCode, code = "") =>
    notSentReason(new DaemonRpcError(status, code, ""));
  expect(notSentReason(new DOMException("", "TimeoutError"))).toBe("no_reply");
  expect(refused(StatusCode.UNAVAILABLE)).toBe("no_reply");
  expect(refused(StatusCode.DEADLINE_EXCEEDED)).toBe("no_reply");
  expect(refused(StatusCode.INTERNAL)).toBe("refused");
  expect(refused(StatusCode.FAILED_PRECONDITION, DOMAIN_CODES.BOT_PAUSED)).toBe("bot_paused");
  expect(refused(StatusCode.NOT_FOUND, DOMAIN_CODES.ATTACHMENT_NOT_FOUND)).toBe("files_gone");
});

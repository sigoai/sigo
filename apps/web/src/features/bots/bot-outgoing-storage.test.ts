// @vitest-environment jsdom
import type { OutgoingMessage } from "@sigo/bots/contract";
import { beforeEach, expect, test } from "vitest";

import { botOutgoing, forgetBotOutgoing } from "./bot-outgoing-storage.ts";

const origin = "https://api.example.com";
const message: OutgoingMessage = {
  operationId: "op",
  conversationId: "main",
  opensConversation: false,
  text: "你好",
  attachments: [],
  afterSeq: 0,
  wantedAt: 1,
  progress: { state: "not_sent", why: "refused" },
};

beforeEach(() => {
  forgetBotOutgoing({ kind: "service", origin });
  localStorage.clear();
});

test("revocation forgets the messages to one computer, and sign-out those of the Service", () => {
  const one = botOutgoing(origin, "env-1", "iris");
  const two = botOutgoing(origin, "env-2", "iris");
  one.add(message);
  two.add(message);
  expect(botOutgoing(origin, "env-1", "iris")).toBe(one);
  forgetBotOutgoing({ kind: "environment", origin, environmentId: "env-1" });
  expect(one.store.getState().messages).toEqual([]);
  expect(two.store.getState().messages).toEqual([message]);
  // The answer to what was on its way comes after it, and stores nothing.
  one.failed("op", "refused");
  one.add(message);
  expect(localStorage).toHaveLength(1);
  forgetBotOutgoing({ kind: "service", origin });
  expect(two.store.getState().messages).toEqual([]);
  expect(localStorage).toHaveLength(0);
});

test("another window shows what this one sends", () => {
  const outgoing = botOutgoing(origin, "env-1", "iris");
  const key = `sigo:bot-outgoing:v1:${encodeURIComponent(origin)}:env-1:iris`;
  localStorage.setItem(key, JSON.stringify([message]));
  window.dispatchEvent(new StorageEvent("storage", { key }));
  expect(outgoing.store.getState().messages).toEqual([message]);
});

// @vitest-environment jsdom
import type { OutgoingMessage } from "@sigo/bots/contract";
import { beforeEach, expect, test } from "vitest";

import {
  botOutgoing,
  botsWithKeptMessages,
  countKeptMessages,
  forgetBotOutgoing,
} from "./bot-outgoing-storage.ts";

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

test("the browser knows which Bots it keeps messages for, and how many a sign-out deletes", () => {
  botOutgoing(origin, "env-1", "iris").add(message);
  const nova = botOutgoing(origin, "env-1", "nova");
  nova.add(message);
  nova.add({ ...message, operationId: "other" });
  nova.cancel("other");
  botOutgoing("https://self.example.com", "env-1", "iris").add(message);
  expect(botsWithKeptMessages(origin, "env-1").toSorted()).toEqual(["iris", "nova"]);
  expect(botsWithKeptMessages(origin, "env-2")).toEqual([]);
  // What was canceled is no loss, and another Service is not signed out of.
  expect(countKeptMessages(origin)).toBe(2);
});

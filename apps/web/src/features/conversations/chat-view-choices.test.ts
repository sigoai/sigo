import { beforeEach, expect, test } from "vitest";

import {
  clearChatViews,
  forgetComputerChatViews,
  MAX_CHAT_VIEWS,
  readChatView,
  recordChatView,
} from "./chat-view-choices.ts";

const ORIGIN = "https://api.example.com";
const terminal = (terminalId: string, environmentId = "env-1") => ({
  environmentId,
  coreId: "core-1",
  terminalId,
});

beforeEach(() => localStorage.clear());

test("a terminal opens in Terminal, with the normal amount of detail, until the user chooses", () => {
  expect(readChatView(ORIGIN, terminal("t1"))).toEqual({ chat: false, detailed: false });
  recordChatView(ORIGIN, terminal("t1"), { chat: true, detailed: false });
  expect(readChatView(ORIGIN, terminal("t1"))).toEqual({ chat: true, detailed: false });
  expect(readChatView(ORIGIN, terminal("t2"))).toEqual({ chat: false, detailed: false });
  expect(readChatView(ORIGIN, terminal("t1", "env-2"))).toEqual({ chat: false, detailed: false });
});

test("the default is not stored, and the oldest choice leaves first", () => {
  recordChatView(ORIGIN, terminal("t0"), { chat: true, detailed: false });
  recordChatView(ORIGIN, terminal("t0"), { chat: false, detailed: false });
  expect(localStorage).toHaveLength(0);

  for (let at = 0; at <= MAX_CHAT_VIEWS; at += 1)
    recordChatView(ORIGIN, terminal(`t${at}`), { chat: true, detailed: false });
  expect(readChatView(ORIGIN, terminal("t0")).chat).toBe(false);
  expect(readChatView(ORIGIN, terminal("t1")).chat).toBe(true);
});

test("signing out clears the choices of that Service only", () => {
  const other = "https://other.example.com";
  for (const origin of [ORIGIN, other])
    recordChatView(origin, terminal("t1"), { chat: true, detailed: true });
  clearChatViews(ORIGIN);
  expect(readChatView(ORIGIN, terminal("t1")).chat).toBe(false);
  expect(readChatView(other, terminal("t1")).chat).toBe(true);
});

test("a lost computer takes its own choices with it", () => {
  recordChatView(ORIGIN, terminal("t1"), { chat: true, detailed: false });
  recordChatView(ORIGIN, terminal("t1", "env-2"), { chat: true, detailed: false });
  forgetComputerChatViews(ORIGIN, "env-1");
  expect(readChatView(ORIGIN, terminal("t1")).chat).toBe(false);
  expect(readChatView(ORIGIN, terminal("t1", "env-2")).chat).toBe(true);
});

test("a stored value of another shape is ignored", () => {
  recordChatView(ORIGIN, terminal("t1"), { chat: true, detailed: false });
  const key = localStorage.key(0)!;
  for (const raw of ["{", "{}", '[{"terminal":["env-1"],"chat":true}]']) {
    localStorage.setItem(key, raw);
    expect(readChatView(ORIGIN, terminal("t1")).chat).toBe(false);
  }
});

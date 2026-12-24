import { beforeEach, expect, test } from "vitest";

import {
  clearChatViews,
  forgetComputerChatViews,
  MAX_CHAT_VIEWS,
  readChatView,
  recordChatView,
} from "./chat-view-choices.ts";

const SERVICE = "https://api.example.com";
const ACCOUNT = { origin: SERVICE, accountId: "user-1" };
const terminal = (terminalId: string, environmentId = "env-1") => ({
  environmentId,
  coreId: "core-1",
  terminalId,
});

beforeEach(() => localStorage.clear());

test("a terminal opens in Terminal, with the normal amount of detail, until the user chooses", () => {
  expect(readChatView(ACCOUNT, terminal("t1"))).toEqual({ chat: false, detailed: false });
  recordChatView(ACCOUNT, terminal("t1"), { chat: true, detailed: false });
  expect(readChatView(ACCOUNT, terminal("t1"))).toEqual({ chat: true, detailed: false });
  expect(readChatView(ACCOUNT, terminal("t2"))).toEqual({ chat: false, detailed: false });
  expect(readChatView(ACCOUNT, terminal("t1", "env-2"))).toEqual({ chat: false, detailed: false });
});

test("the default is not stored, and the oldest choice leaves first", () => {
  recordChatView(ACCOUNT, terminal("t0"), { chat: true, detailed: false });
  recordChatView(ACCOUNT, terminal("t0"), { chat: false, detailed: false });
  expect(localStorage).toHaveLength(0);

  for (let at = 0; at <= MAX_CHAT_VIEWS; at += 1)
    recordChatView(ACCOUNT, terminal(`t${at}`), { chat: true, detailed: false });
  expect(readChatView(ACCOUNT, terminal("t0")).chat).toBe(false);
  expect(readChatView(ACCOUNT, terminal("t1")).chat).toBe(true);
});

test("signing out clears the choices of that Service only", () => {
  const other = { origin: "https://other.example.com", accountId: "user-1" };
  const colleague = { origin: SERVICE, accountId: "user-2" };
  for (const account of [ACCOUNT, colleague, other])
    recordChatView(account, terminal("t1"), { chat: true, detailed: true });
  clearChatViews(SERVICE);
  expect(readChatView(ACCOUNT, terminal("t1")).chat).toBe(false);
  expect(readChatView(colleague, terminal("t1")).chat).toBe(false);
  expect(readChatView(other, terminal("t1")).chat).toBe(true);
});

test("a lost computer takes its own choices with it", () => {
  recordChatView(ACCOUNT, terminal("t1"), { chat: true, detailed: false });
  recordChatView(ACCOUNT, terminal("t1", "env-2"), { chat: true, detailed: false });
  forgetComputerChatViews(SERVICE, "env-1");
  expect(readChatView(ACCOUNT, terminal("t1")).chat).toBe(false);
  expect(readChatView(ACCOUNT, terminal("t1", "env-2")).chat).toBe(true);
});

test("a stored value of another shape is ignored", () => {
  recordChatView(ACCOUNT, terminal("t1"), { chat: true, detailed: false });
  const key = localStorage.key(0)!;
  for (const raw of ["{", "{}", '[{"terminal":["env-1"],"chat":true}]']) {
    localStorage.setItem(key, raw);
    expect(readChatView(ACCOUNT, terminal("t1")).chat).toBe(false);
  }
});

test("accounts of one Service do not share their choices", () => {
  const colleague = { ...ACCOUNT, accountId: "user-2" };
  recordChatView(ACCOUNT, terminal("t1"), { chat: true, detailed: true });
  expect(readChatView(colleague, terminal("t1"))).toEqual({ chat: false, detailed: false });
  recordChatView(colleague, terminal("t1"), { chat: true, detailed: false });
  recordChatView(colleague, terminal("t1"), { chat: false, detailed: false });
  expect(readChatView(ACCOUNT, terminal("t1"))).toEqual({ chat: true, detailed: true });
});

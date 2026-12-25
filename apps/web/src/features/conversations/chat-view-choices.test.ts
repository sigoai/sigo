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

test("a terminal opens in Terminal until the user chooses", () => {
  expect(readChatView(ACCOUNT, terminal("t1"))).toBe(false);
  recordChatView(ACCOUNT, terminal("t1"), true);
  expect(readChatView(ACCOUNT, terminal("t1"))).toBe(true);
  expect(readChatView(ACCOUNT, terminal("t2"))).toBe(false);
  expect(readChatView(ACCOUNT, terminal("t1", "env-2"))).toBe(false);
});

test("the default is not stored, and the oldest choice leaves first", () => {
  recordChatView(ACCOUNT, terminal("t0"), true);
  recordChatView(ACCOUNT, terminal("t0"), false);
  expect(localStorage).toHaveLength(0);

  for (let at = 0; at <= MAX_CHAT_VIEWS; at += 1) recordChatView(ACCOUNT, terminal(`t${at}`), true);
  expect(readChatView(ACCOUNT, terminal("t0"))).toBe(false);
  expect(readChatView(ACCOUNT, terminal("t1"))).toBe(true);
});

test("signing out clears the choices of that Service only", () => {
  const other = { origin: "https://other.example.com", accountId: "user-1" };
  const colleague = { origin: SERVICE, accountId: "user-2" };
  for (const account of [ACCOUNT, colleague, other]) recordChatView(account, terminal("t1"), true);
  clearChatViews(SERVICE);
  expect(readChatView(ACCOUNT, terminal("t1"))).toBe(false);
  expect(readChatView(colleague, terminal("t1"))).toBe(false);
  expect(readChatView(other, terminal("t1"))).toBe(true);
});

test("a lost computer takes its own choices with it", () => {
  recordChatView(ACCOUNT, terminal("t1"), true);
  recordChatView(ACCOUNT, terminal("t1", "env-2"), true);
  forgetComputerChatViews(SERVICE, "env-1");
  expect(readChatView(ACCOUNT, terminal("t1"))).toBe(false);
  expect(readChatView(ACCOUNT, terminal("t1", "env-2"))).toBe(true);
});

test("a stored value of another shape is ignored", () => {
  recordChatView(ACCOUNT, terminal("t1"), true);
  const key = localStorage.key(0)!;
  for (const raw of ["{", "{}", '[{"terminal":["env-1"],"chat":true}]']) {
    localStorage.setItem(key, raw);
    expect(readChatView(ACCOUNT, terminal("t1"))).toBe(false);
  }
});

test("accounts of one Service do not share their choices", () => {
  const colleague = { ...ACCOUNT, accountId: "user-2" };
  recordChatView(ACCOUNT, terminal("t1"), true);
  expect(readChatView(colleague, terminal("t1"))).toBe(false);
  recordChatView(colleague, terminal("t1"), true);
  recordChatView(colleague, terminal("t1"), false);
  expect(readChatView(ACCOUNT, terminal("t1"))).toBe(true);
});

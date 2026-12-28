// @vitest-environment jsdom
import { act, renderHook } from "@testing-library/react";
import { beforeEach, expect, test, vi } from "vitest";

import type { PaletteAccount } from "../preferences/palette-account.ts";
import { forgetBotDrafts, useBotDraft } from "./bot-draft-storage.ts";

const signIn = vi.hoisted(() => ({ account: undefined as PaletteAccount | undefined }));
vi.mock("../preferences/palette-account.ts", async (original) => ({
  ...(await original<typeof import("../preferences/palette-account.ts")>()),
  usePaletteAccount: () => signIn.account,
}));

const origin = "https://api.example.com";
const draft = (environmentId = "env-1", botId = "bot-1") =>
  renderHook(() => useBotDraft(environmentId, botId));

function type(view: ReturnType<typeof draft>, text: string) {
  act(() => view.result.current[1](text));
}

beforeEach(() => {
  localStorage.clear();
  signIn.account = { origin, accountId: "acct-1" };
  forgetBotDrafts({ kind: "service", origin });
});

test("a draft survives reopening the view, per account and Bot, until it is emptied", () => {
  const first = draft();
  act(() => first.result.current[1]("你好, unsent"));
  first.unmount();

  expect(draft().result.current[0]).toBe("你好, unsent");
  expect(draft("env-1", "bot-2").result.current[0]).toBe("");
  signIn.account = { origin, accountId: "acct-2" };
  expect(draft().result.current[0]).toBe("");

  signIn.account = { origin, accountId: "acct-1" };
  type(draft(), "");
  expect(localStorage).toHaveLength(0);
});

test("the stored draft appears once the account has loaded", () => {
  type(draft(), "kept");
  signIn.account = undefined;
  const view = draft();
  expect(view.result.current[0]).toBe("");
  signIn.account = { origin, accountId: "acct-1" };
  view.rerender();
  expect(view.result.current[0]).toBe("kept");
});

test("revocation clears one Environment and sign-out clears the Service", () => {
  type(draft("env-1"), "one");
  type(draft("env-2"), "two");
  forgetBotDrafts({ kind: "environment", origin, environmentId: "env-1" });
  expect(draft("env-1").result.current[0]).toBe("");
  expect(draft("env-2").result.current[0]).toBe("two");
  forgetBotDrafts({ kind: "service", origin });
  expect(localStorage).toHaveLength(0);
});

test("signing in takes what was typed without an account along, once", () => {
  const signedOut = { origin, accountId: "signed-out" };
  signIn.account = signedOut;
  type(draft("env-1", "bot-7"), "typed before signing in");
  type(draft("env-1", "bot-8"), "older");

  signIn.account = { origin, accountId: "acct-3" };
  expect(draft("env-1", "bot-7").result.current[0]).toBe("typed before signing in");
  signIn.account = signedOut;
  expect(draft("env-1", "bot-7").result.current[0]).toBe("");

  // What the account wrote itself is not replaced.
  localStorage.setItem(
    `sigo:bot-draft:v1:${encodeURIComponent(origin)}:acct-4:env-1:bot-8`,
    JSON.stringify("newer"),
  );
  signIn.account = { origin, accountId: "acct-4" };
  expect(draft("env-1", "bot-8").result.current[0]).toBe("newer");
});

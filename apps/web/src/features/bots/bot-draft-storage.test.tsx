// @vitest-environment jsdom
import { act, renderHook } from "@testing-library/react";
import { beforeEach, expect, test, vi } from "vitest";

import type { PaletteAccount } from "../preferences/palette-account.ts";
import {
  forgetBotDrafts,
  useBotDraft,
  useBotDrafts,
  useForgetDeletedBotDrafts,
} from "./bot-draft-storage.ts";

const signIn = vi.hoisted(() => ({ account: undefined as PaletteAccount | undefined }));
vi.mock("../preferences/palette-account.ts", async (original) => ({
  ...(await original<typeof import("../preferences/palette-account.ts")>()),
  usePaletteAccount: () => signIn.account,
}));

const origin = "https://api.example.com";
const draft = (environmentId = "env-1", botId = "bot-1", conversation?: string) =>
  renderHook(() => useBotDraft(useBotDrafts(environmentId, botId), conversation));

function type(view: ReturnType<typeof draft>, text: string) {
  act(() => view.result.current[1](text));
}

beforeEach(() => {
  signIn.account = { origin, accountId: "acct-1" };
  // The drafts that a test before this one left are forgotten while storage still names them.
  forgetBotDrafts({ kind: "service", origin });
  localStorage.clear();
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

test("each conversation of a Bot keeps a draft of its own, and Main keeps the key it had", () => {
  type(draft(), "for Main");
  type(draft("env-1", "bot-1", "side_a"), "for A");
  type(draft("env-1", "bot-1", "new"), "not sent yet");
  const names = Array.from({ length: localStorage.length }, (_, index) => localStorage.key(index));
  expect(names.toSorted((a, b) => (a ?? "").localeCompare(b ?? ""))).toEqual([
    "sigo:bot-draft:v1:https%3A%2F%2Fapi.example.com:acct-1:env-1:bot-1",
    "sigo:bot-draft:v2:https%3A%2F%2Fapi.example.com:acct-1:env-1:bot-1:new",
    "sigo:bot-draft:v2:https%3A%2F%2Fapi.example.com:acct-1:env-1:bot-1:side_a",
  ]);
  expect(draft().result.current[0]).toBe("for Main");
  expect(draft("env-1", "bot-1", "side_a").result.current[0]).toBe("for A");
  expect(draft("env-1", "bot-1", "side_b").result.current[0]).toBe("");
  expect(draft("env-1", "bot-2", "side_a").result.current[0]).toBe("");
});

test("a late first-message receipt preserves both drafts when the conversation already appeared", () => {
  const page = renderHook(() => useBotDrafts("env-1", "bot-1"));
  act(() => {
    page.result.current.write("new", "While sending");
    page.result.current.write("side_a", "After it appeared");
    page.result.current.move("new", "side_a");
  });
  expect(draft("env-1", "bot-1", "new").result.current[0]).toBe("");
  expect(draft("env-1", "bot-1", "side_a").result.current[0]).toBe(
    "While sending\nAfter it appeared",
  );
});

test("going to another conversation shows its draft, not the words typed in the first", () => {
  let conversation: string | undefined;
  const view = renderHook(() => useBotDraft(useBotDrafts("env-1", "bot-1"), conversation));
  act(() => view.result.current[1]("half a thought"));
  conversation = "side_a";
  view.rerender();
  expect(view.result.current[0]).toBe("");
  act(() => view.result.current[1]("about A"));
  conversation = undefined;
  view.rerender();
  expect(view.result.current[0]).toBe("half a thought");
  conversation = "side_a";
  view.rerender();
  expect(view.result.current[0]).toBe("about A");
});

test("revocation and sign-out forget the drafts of Side conversations too", () => {
  type(draft("env-1", "bot-1", "side_a"), "one");
  type(draft("env-2", "bot-1", "side_a"), "two");
  forgetBotDrafts({ kind: "environment", origin, environmentId: "env-1" });
  expect(draft("env-1", "bot-1", "side_a").result.current[0]).toBe("");
  expect(draft("env-2", "bot-1", "side_a").result.current[0]).toBe("two");
  forgetBotDrafts({ kind: "service", origin });
  expect(localStorage).toHaveLength(0);
});

test("the words typed in a conversation that the Bot no longer has are forgotten, and no others", () => {
  type(draft(), "for Main");
  type(draft("env-1", "bot-1", "new"), "not sent yet");
  type(draft("env-1", "bot-1", "side_kept"), "kept");
  type(draft("env-1", "bot-1", "side_gone"), "gone");
  type(draft("env-1", "bot-2", "side_gone"), "another Bot");
  type(draft("env-2", "bot-1", "side_gone"), "another computer");
  // A draft that an earlier visit left, which this page has not read.
  const left = "sigo:bot-draft:v2:https%3A%2F%2Fapi.example.com:acct-1:env-1:bot-1:side_left";
  localStorage.setItem(left, '"left"');

  let kept: readonly (string | undefined)[] | undefined;
  const view = renderHook(() => useForgetDeletedBotDrafts("env-1", "bot-1", kept));
  // The computer has not said which conversations there are, so nothing is forgotten on a guess.
  expect(draft("env-1", "bot-1", "side_gone").result.current[0]).toBe("gone");
  expect(localStorage.getItem(left)).not.toBeNull();

  kept = ["bot-1", "side_kept", undefined];
  view.rerender();
  expect(draft("env-1", "bot-1", "side_gone").result.current[0]).toBe("");
  expect(localStorage.getItem(left)).toBeNull();
  expect(draft().result.current[0]).toBe("for Main");
  expect(draft("env-1", "bot-1", "new").result.current[0]).toBe("not sent yet");
  expect(draft("env-1", "bot-1", "side_kept").result.current[0]).toBe("kept");
  expect(draft("env-1", "bot-2", "side_gone").result.current[0]).toBe("another Bot");
  expect(draft("env-2", "bot-1", "side_gone").result.current[0]).toBe("another computer");
});

test("words that come back after the owner went on stay where they were written", () => {
  let conversation: string | undefined = "side_a";
  const view = renderHook(() => useBotDraft(useBotDrafts("env-1", "bot-1"), conversation));
  const giveBack = view.result.current[1];
  conversation = "side_b";
  view.rerender();
  act(() => view.result.current[1]("about B"));
  act(() => giveBack((current) => current || "about A"));
  expect(view.result.current[0]).toBe("about B");
  expect(draft("env-1", "bot-1", "side_a").result.current[0]).toBe("about A");
  // Something else was written there since.
  act(() => giveBack((current) => current || "again"));
  expect(draft("env-1", "bot-1", "side_a").result.current[0]).toBe("about A");
});

test("words that come back after the sign-out are not stored", () => {
  const view = draft("env-1", "bot-1", "side_a");
  view.unmount();
  forgetBotDrafts({ kind: "service", origin });
  act(() => view.result.current[1]("late"));
  expect(localStorage).toHaveLength(0);
});

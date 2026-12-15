import { act, renderHook } from "@testing-library/react";
import { afterEach, expect, test, vi } from "vitest";

import { useBotsSidebarHidden } from "../bots/bots-api.ts";
import { rememberedWorktreeTab, rememberWorktreeVisit } from "./compact-worktree.ts";
import { useComputerFilter } from "./computer-filter-preference.ts";

afterEach(() => vi.restoreAllMocks());

function externalWrite(key: string, value: string) {
  localStorage.setItem(key, value);
  window.dispatchEvent(new StorageEvent("storage", { key, newValue: value }));
}

test("uses a validated Computer filter on render, shares writes, and keeps the filter on quota failure", () => {
  const key = "sigo:computer-filter";
  const computer = "01234567-0123-0123-0123-012345678901";
  externalWrite(key, "invalid-computer");
  const first = renderHook(useComputerFilter);
  expect(first.result.current.filter).toBe("all");
  const local = "11234567-0123-0123-0123-012345678901";
  const second = renderHook(() => useComputerFilter(local));
  expect(second.result.current.filter).toBe(local);
  act(() => first.result.current.setFilter(computer));
  expect(second.result.current.filter).toBe(computer);

  vi.spyOn(localStorage, "setItem").mockImplementationOnce(() => {
    throw new Error("Quota full");
  });
  act(() => first.result.current.setFilter("all"));
  expect(second.result.current.filter).toBe(computer);

  act(() => externalWrite(key, "all"));
  expect(second.result.current.filter).toBe("all");
});

test("rejects corrupt Worktree visits and preserves the previous history on a failed write", () => {
  const key = "sigo:worktree-visits";
  const scope = { environmentId: "environment", coreId: "core", spaceId: "space" };
  externalWrite(key, "invalid JSON");
  expect(rememberedWorktreeTab(scope)).toBeUndefined();
  externalWrite(key, JSON.stringify({ spaces: [{ ...scope, tabId: "" }], checkouts: [] }));
  expect(rememberedWorktreeTab(scope)).toBeUndefined();
  rememberWorktreeVisit(scope, "old-tab", "/old");

  vi.spyOn(localStorage, "setItem").mockImplementationOnce(() => {
    throw new Error("Quota full");
  });
  rememberWorktreeVisit(scope, "new-tab", "/new");
  expect(rememberedWorktreeTab(scope)).toBe("old-tab");
  externalWrite(
    key,
    JSON.stringify({ spaces: [{ ...scope, tabId: "external-tab" }], checkouts: [] }),
  );
  expect(rememberedWorktreeTab(scope)).toBe("external-tab");
});

test("migrates Worktree visits stored under the retired projects key and writes them back", async () => {
  const key = "sigo:worktree-visits";
  const scope = { environmentId: "environment", coreId: "core", spaceId: "space" };
  const checkout = { environmentId: "environment", coreId: "core", path: "/repo" };
  localStorage.setItem(
    key,
    JSON.stringify({ projects: [{ ...scope, tabId: "legacy-tab" }], checkouts: [checkout] }),
  );
  vi.resetModules();
  const fresh = await import("./compact-worktree.ts");
  expect(fresh.rememberedWorktreeTab(scope)).toBe("legacy-tab");
  expect(JSON.parse(localStorage.getItem(key) ?? "null")).toEqual({
    spaces: [{ ...scope, tabId: "legacy-tab" }],
    checkouts: [checkout],
  });

  externalWrite(
    key,
    JSON.stringify({ projects: [{ ...scope, tabId: "other-tab" }], checkouts: [] }),
  );
  expect(fresh.rememberedWorktreeTab(scope)).toBe("other-tab");
});

test("keeps Bot sidebar visibility when persistent storage rejects a write", () => {
  const key = "sigo:bots-sidebar-hidden";
  externalWrite(key, '{"hidden":true}');
  const preference = renderHook(useBotsSidebarHidden);
  expect(preference.result.current.hidden).toBe(false);
  act(preference.result.current.hide);
  expect(preference.result.current.hidden).toBe(true);
  expect(localStorage.getItem(key)).toBe("true");

  vi.spyOn(localStorage, "setItem").mockImplementationOnce(() => {
    throw new Error("Quota full");
  });
  act(preference.result.current.show);
  expect(preference.result.current.hidden).toBe(true);
  expect(localStorage.getItem(key)).toBe("true");
});

import { act, renderHook } from "@testing-library/react";
import { afterEach, expect, test, vi } from "vitest";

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
  const second = renderHook(useComputerFilter);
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
  const scope = { environmentId: "environment", coreId: "core", spaceId: "project" };
  externalWrite(key, "invalid JSON");
  expect(rememberedWorktreeTab(scope)).toBeUndefined();
  externalWrite(key, JSON.stringify({ projects: [{ ...scope, tabId: "" }], checkouts: [] }));
  expect(rememberedWorktreeTab(scope)).toBeUndefined();
  rememberWorktreeVisit(scope, "old-tab", "/old");

  vi.spyOn(localStorage, "setItem").mockImplementationOnce(() => {
    throw new Error("Quota full");
  });
  rememberWorktreeVisit(scope, "new-tab", "/new");
  expect(rememberedWorktreeTab(scope)).toBe("old-tab");
  externalWrite(
    key,
    JSON.stringify({ projects: [{ ...scope, tabId: "external-tab" }], checkouts: [] }),
  );
  expect(rememberedWorktreeTab(scope)).toBe("external-tab");
});

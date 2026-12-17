import type { LayoutSnapshot } from "@sigo/layout/contract";
import { afterEach, describe, expect, test, vi } from "vitest";

import {
  beginClose,
  captureClosed,
  closedHistory,
  CLOSED_HISTORY_LIMIT,
  forgetClosedOn,
  hasPendingClose,
  pendingClosesSettled,
  rememberClosed,
  retainClosed,
  type ClosedEntry,
} from "./closed-history.ts";

const block = (id: string, terminal: string) => ({ id, type: "block", content: { terminal } });
const layout: LayoutSnapshot = {
  spaces: [
    {
      id: "sp-1",
      color: "teal",
      tabs: [
        { id: "tb-1", root: { id: "r-1", type: "row", children: [block("p-1", "t1")] } },
        {
          id: "tb-2",
          root: {
            id: "r-2",
            type: "row",
            children: [
              block("p-2", "t2"),
              block("p-3", "t1"),
              { id: "p-4", type: "block", content: { file: { path: "/a.md" } } },
            ],
          },
        },
      ],
    },
  ],
};

function entry(name: string, environmentId = "env-a"): ClosedEntry {
  const closed = captureClosed(layout, { spaceId: "sp-1", tabId: "tb-2", paneId: "p-2" });
  if (!closed) throw new Error("The pane is in the layout.");
  return { id: crypto.randomUUID(), environmentId, coreId: "core", kind: "pane", name, ...closed };
}

afterEach(() => {
  vi.restoreAllMocks();
  vi.useRealTimers();
  closedHistory(true).clear();
  closedHistory(false).clear();
});

describe("captureClosed", () => {
  test("keeps the Space with only the affected Tab, its position, and unknown fields", () => {
    expect(captureClosed(layout, { spaceId: "sp-1", tabId: "tb-2", paneId: "p-2" })).toEqual({
      space: { id: "sp-1", color: "teal", tabs: [layout.spaces[0]?.tabs[1]] },
      paneId: "p-2",
      spaceIndex: 0,
      tabIndex: 1,
      sharedTerminals: [],
      running: true,
    });
  });

  test("lists terminals another Pane still shows, and nothing running for a File pane", () => {
    expect(captureClosed(layout, { spaceId: "sp-1", tabId: "tb-2" })?.sharedTerminals).toEqual([
      "t1",
    ]);
    expect(captureClosed(layout, { spaceId: "sp-1", tabId: "tb-2", paneId: "p-4" })?.running).toBe(
      false,
    );
    expect(captureClosed(layout, { spaceId: "sp-1", tabId: "gone" })).toBeNull();
  });
});

describe("closed history", () => {
  test("keeps the newest closes across a reload, on Desktop in localStorage and on Web per browser tab", () => {
    for (const desktop of [true, false]) {
      const history = closedHistory(desktop);
      for (let index = 0; index < CLOSED_HISTORY_LIMIT + 2; index += 1)
        rememberClosed(history, entry(`pane ${index}`));
      history.rehydrate();
      expect(history.getState()).toHaveLength(20);
      expect(history.getState()[0]?.name).toBe("pane 2");
      expect(history.getState().at(-1)?.name).toBe("pane 21");
    }
    expect(localStorage.getItem("sigo:closed-history")).toContain("pane 21");
    expect(sessionStorage.getItem("sigo:tab-closed-history")).toContain("pane 21");
  });

  test("drops older closes when storage is full, and reports when even one does not fit", () => {
    const history = closedHistory(false);
    rememberClosed(history, entry("old"));
    const write = vi.spyOn(Storage.prototype, "setItem");
    write.mockImplementationOnce(() => {
      throw new DOMException("full", "QuotaExceededError");
    });
    expect(rememberClosed(history, entry("new"))).toBe(true);
    expect(history.getState().map(({ name }) => name)).toEqual(["new"]);
    write.mockImplementation(() => {
      throw new DOMException("full", "QuotaExceededError");
    });
    expect(rememberClosed(history, entry("newest"))).toBe(false);
  });

  test("forgets a disconnected computer and ignores malformed stored data", () => {
    const history = closedHistory(false);
    rememberClosed(history, entry("a"));
    rememberClosed(history, entry("b", "env-b"));
    forgetClosedOn("env-a");
    expect(history.getState().map(({ name }) => name)).toEqual(["b"]);
    retainClosed(history, () => false);
    expect(history.getState()).toEqual([]);
    sessionStorage.setItem("sigo:tab-closed-history", '{"version":1,"data":[{"id":"x"}]}');
    history.rehydrate();
    expect(history.getState()).toEqual([]);
  });
});

test("undo waits for a close that is still being saved, but not forever", async () => {
  vi.useFakeTimers();
  const settle = beginClose();
  beginClose();
  let ready = false;
  const waiting = pendingClosesSettled().then(() => {
    ready = true;
  });
  settle();
  await vi.advanceTimersByTimeAsync(4_000);
  expect(ready).toBe(false);
  expect(hasPendingClose()).toBe(true);
  await vi.advanceTimersByTimeAsync(1_000);
  await waiting;
  expect(hasPendingClose()).toBe(false);
});

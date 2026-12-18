import { afterEach, beforeEach, expect, test, vi } from "vitest";

import { loadWorkbench, type StartupDaemon } from "../src/workbench-startup.ts";

const target = "sigo-local://workbench/computers/env-1";
const offlineSettings = "sigo-local://workbench/?settings=general";

beforeEach(() => void vi.useFakeTimers());
afterEach(() => void vi.useRealTimers());

function openWindow(
  initial: Partial<Pick<StartupDaemon, "serving" | "intentionallyOffline" | "needsUpdate">> = {},
  immediate = false,
) {
  const waiting = new Set<() => void>();
  const changes = new Set<() => void>();
  const daemon = {
    serving: false,
    intentionallyOffline: false,
    needsUpdate: false,
    ...initial,
    whenServing: (signal: AbortSignal) =>
      new Promise<void>((resolve, reject) => {
        waiting.add(resolve);
        signal.addEventListener("abort", () => reject(signal.reason), { once: true });
      }),
    onChange(listener: () => void) {
      changes.add(listener);
      return () => void changes.delete(listener);
    },
  };
  const visited: string[] = [];
  const closed = new AbortController();
  const done = loadWorkbench({
    view: {
      loadURL: async (url) => void visited.push(url),
      reload: () => void visited.push("reload"),
    },
    daemon,
    targetUrl: target,
    immediate,
    signal: closed.signal,
  }).catch((error: unknown) => {
    if (!closed.signal.aborted) throw error;
  });
  return {
    visited,
    closed,
    done,
    changes,
    serve() {
      daemon.serving = true;
      for (const release of waiting) release();
    },
    refuse() {
      daemon.needsUpdate = true;
      for (const notify of changes) notify();
    },
  };
}

test("a served Host daemon opens the workbench at once", async () => {
  const window = openWindow({ serving: true });
  await window.done;
  expect(window.visited).toEqual([target]);
});

test("a Host daemon that answers within 10 seconds opens the workbench without This computer Settings", async () => {
  const window = openWindow();
  await vi.advanceTimersByTimeAsync(9_900);
  expect(window.visited).toEqual([]);
  window.serve();
  await window.done;
  expect(window.visited).toEqual([target]);
  expect(vi.getTimerCount()).toBe(0);
});

test("after 10 seconds This computer Settings opens, and reloads once the Host daemon serves", async () => {
  const window = openWindow();
  await vi.advanceTimersByTimeAsync(10_000);
  expect(window.visited).toEqual([offlineSettings]);
  await vi.advanceTimersByTimeAsync(60_000);
  expect(window.visited).toEqual([offlineSettings]);
  window.serve();
  await window.done;
  expect(window.visited).toEqual([offlineSettings, "reload"]);
});

test("a computer taken offline opens This computer Settings without waiting", async () => {
  const window = openWindow({ intentionallyOffline: true });
  await vi.advanceTimersByTimeAsync(0);
  expect(window.visited).toEqual([offlineSettings]);
});

test("a protocol mismatch found during the grace period opens This computer Settings at once", async () => {
  const window = openWindow();
  await vi.advanceTimersByTimeAsync(300);
  window.refuse();
  await vi.advanceTimersByTimeAsync(0);
  expect(window.visited).toEqual([offlineSettings]);
  expect(window.changes.size).toBe(0);
});

test("a window closed while waiting loads nothing more", async () => {
  const window = openWindow();
  await vi.advanceTimersByTimeAsync(10_000);
  window.closed.abort();
  window.serve();
  await window.done;
  expect(window.visited).toEqual([offlineSettings]);
});

test("the Vite dev workbench opens at once, with or without a Host daemon", async () => {
  const window = openWindow({}, true);
  await window.done;
  expect(window.visited).toEqual([target]);
});

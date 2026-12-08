import { afterEach, beforeEach, expect, test, vi } from "vitest";

import { FirstScreen } from "./first-screen.ts";

// First-screen completion check (SIGO-293): consider complete 32 ms after the replay burst pauses; wait at most 1 s during continuous output; report only once.

let ready = 0;
let screen: FirstScreen;

beforeEach(() => {
  vi.useFakeTimers();
  ready = 0;
  screen = new FirstScreen({
    schedule(ms, run) {
      const timer = setTimeout(run, ms);
      return () => clearTimeout(timer);
    },
    ready: () => void ready++,
  });
});

afterEach(() => {
  vi.useRealTimers();
});

test("还没有尺寸或输出时不报告", () => {
  vi.advanceTimersByTime(5000);
  expect(ready).toBe(0);
});

test("重放连续到达时等它停下 32 ms 才算收齐", () => {
  screen.activity();
  vi.advanceTimersByTime(20);
  screen.activity();
  vi.advanceTimersByTime(31);
  expect(ready).toBe(0);
  vi.advanceTimersByTime(1);
  expect(ready).toBe(1);
  expect(screen.done).toBe(true);
  // Subsequent output is new PTY output and should not report again.
  screen.activity();
  vi.advanceTimersByTime(100);
  expect(ready).toBe(1);
});

test("一直刷屏时最多等 1 s", () => {
  for (let elapsed = 0; elapsed < 999; elapsed += 10) {
    screen.activity();
    vi.advanceTimersByTime(10);
  }
  expect(ready).toBe(1);
  vi.advanceTimersByTime(2000);
  expect(ready).toBe(1);
});

test("挂载结束后不再报告", () => {
  screen.activity();
  screen.dispose();
  vi.advanceTimersByTime(2000);
  expect(ready).toBe(0);
});

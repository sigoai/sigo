import { afterEach, beforeEach, expect, test, vi } from "vitest";

import { RedrawWait } from "./redraw-wait.ts";

beforeEach(() => {
  vi.useFakeTimers();
});

afterEach(() => {
  vi.useRealTimers();
});

const REDRAW = new TextEncoder().encode("\x1b[2J\x1b[Hredraw");
/** Full-screen resync sent by core right after resizing (CAN + DECSTR prefix, captured in practice), not program redraw. */
const SNAPSHOT = new TextEncoder().encode("\x18\x1b[!p\x1b[?25lsnapshot");

const schedule = (ms: number, run: () => void) => {
  const timer = setTimeout(run, ms);
  return () => clearTimeout(timer);
};

// Size still mismatches on click (fallback): keep old screen and wait for program redraw at new size -- output from core after PTY reaches target size, quiet for 32 ms.

test("PTY 到目标尺寸、随后的重画输出停下 32 ms 才算画好", async () => {
  const wait = new RedrawWait({ cols: 90, rows: 30 }, schedule);
  let done = false;
  void wait.done.then(() => (done = true));
  // Output while PTY is still at the old size does not count.
  wait.output(REDRAW);
  vi.advanceTimersByTime(100);
  wait.size({ cols: 90, rows: 30 });
  vi.advanceTimersByTime(100);
  await vi.advanceTimersByTimeAsync(0);
  expect(done).toBe(false);
  wait.output(REDRAW);
  vi.advanceTimersByTime(20);
  wait.output(REDRAW);
  await vi.advanceTimersByTimeAsync(31);
  expect(done).toBe(false);
  await vi.advanceTimersByTimeAsync(1);
  expect(done).toBe(true);
});

test("PTY 尺寸又被改走：重新等它回到目标尺寸；取消时立即结束", async () => {
  const wait = new RedrawWait({ cols: 90, rows: 30 }, schedule);
  let done = false;
  void wait.done.then(() => (done = true));
  wait.size({ cols: 90, rows: 30 });
  wait.output(REDRAW);
  wait.size({ cols: 80, rows: 24 });
  await vi.advanceTimersByTimeAsync(100);
  expect(done).toBe(false);
  wait.cancel();
  await vi.advanceTimersByTimeAsync(0);
  expect(done).toBe(true);
});

test("core 改尺寸后紧跟的整屏重同步不算程序重画：等程序自己的输出", async () => {
  const wait = new RedrawWait({ cols: 90, rows: 30 }, schedule);
  let done = false;
  void wait.done.then(() => (done = true));
  wait.size({ cols: 90, rows: 30 });
  wait.output(SNAPSHOT);
  await vi.advanceTimersByTimeAsync(100);
  expect(done).toBe(false);
  wait.output(REDRAW);
  await vi.advanceTimersByTimeAsync(32);
  expect(done).toBe(true);
});

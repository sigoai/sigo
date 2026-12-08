import { afterEach, beforeEach, expect, test, vi } from "vitest";

import { WINCH_RESPONSE_MS, WinchResponse } from "./winch-response.ts";

beforeEach(() => {
  vi.useFakeTimers();
});

afterEach(() => {
  vi.useRealTimers();
});

const REDRAW = new TextEncoder().encode("\x1b[2J\x1b[Hredraw");
/** Full-screen resync sent by core right after resizing (starts with CAN + DECSTR), not a program redraw. */
const SNAPSHOT = new TextEncoder().encode("\x18\x1b[!p\x1b[?25lsnapshot");

const schedule = (ms: number, run: () => void) => {
  const timer = setTimeout(run, ms);
  return () => clearTimeout(timer);
};

function setup() {
  const reports: boolean[] = [];
  const response = new WinchResponse(schedule, (redraws) => reports.push(redraws));
  return { response, reports };
}

// SIGO-296: click fallback only helps programs that redraw on SIGWINCH. Static output (logs,
// finished commands) produces no bytes on PTY resize, so waiting until the cap wastes 150 ms.
// The worker learns this from whether output follows each PTY resize, so the main thread can skip waiting.

test("挂上后第一份尺寸不算尺寸变化：什么都不报", () => {
  const { response, reports } = setup();
  response.size({ cols: 80, rows: 24 });
  vi.advanceTimersByTime(WINCH_RESPONSE_MS * 2);
  expect(reports).toEqual([]);
});

test("尺寸变了以后程序在上限内没出字（core 的整屏重同步不算）：报不重画", () => {
  const { response, reports } = setup();
  response.size({ cols: 80, rows: 24 });
  response.size({ cols: 90, rows: 30 });
  response.output(SNAPSHOT);
  vi.advanceTimersByTime(WINCH_RESPONSE_MS - 1);
  expect(reports).toEqual([]);
  vi.advanceTimersByTime(1);
  expect(reports).toEqual([false]);
});

test("尺寸变了以后程序出字：报会重画；同样的结论不重复报", () => {
  const { response, reports } = setup();
  response.size({ cols: 80, rows: 24 });
  response.size({ cols: 90, rows: 30 });
  response.output(SNAPSHOT);
  vi.advanceTimersByTime(60);
  response.output(REDRAW);
  expect(reports).toEqual([true]);
  vi.advanceTimersByTime(WINCH_RESPONSE_MS * 2);
  response.size({ cols: 80, rows: 24 });
  response.output(REDRAW);
  expect(reports).toEqual([true]);
});

test("程序换了（之前不重画、现在重画）：按最近一次尺寸变化改报", () => {
  const { response, reports } = setup();
  response.size({ cols: 80, rows: 24 });
  response.size({ cols: 90, rows: 30 });
  vi.advanceTimersByTime(WINCH_RESPONSE_MS);
  response.size({ cols: 80, rows: 24 });
  response.output(REDRAW);
  expect(reports).toEqual([false, true]);
});

test("尺寸没变化时的输出不算；同一尺寸的回报不重新计时", () => {
  const { response, reports } = setup();
  response.size({ cols: 80, rows: 24 });
  response.output(REDRAW);
  response.size({ cols: 80, rows: 24 });
  vi.advanceTimersByTime(WINCH_RESPONSE_MS * 2);
  expect(reports).toEqual([]);
});

test("卸下后不再报", () => {
  const { response, reports } = setup();
  response.size({ cols: 80, rows: 24 });
  response.size({ cols: 90, rows: 30 });
  response.dispose();
  vi.advanceTimersByTime(WINCH_RESPONSE_MS * 2);
  expect(reports).toEqual([]);
});

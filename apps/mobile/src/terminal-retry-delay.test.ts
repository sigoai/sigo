import { afterEach, beforeEach, expect, test, vi } from "vitest";

import { TerminalRetryDelay } from "./terminal-retry-delay.ts";

beforeEach(() => {
  vi.useFakeTimers();
  // The longest wait that the jitter allows.
  vi.spyOn(Math, "random").mockReturnValue(1);
});
afterEach(() => {
  vi.useRealTimers();
  vi.restoreAllMocks();
});

function waits(delay: TerminalRetryDelay, count: number): number[] {
  return Array.from({ length: count }, () => {
    const wait = delay.next();
    vi.advanceTimersByTime(wait);
    return wait;
  });
}

test("a second while the computer keeps control, and then up to 30 seconds", () => {
  expect(waits(new TerminalRetryDelay(), 18)).toEqual([
    ...Array.from({ length: 11 }, () => 1_000),
    2_000,
    4_000,
    8_000,
    16_000,
    30_000,
    30_000,
    30_000,
  ]);
});

test("terminals that lost the computer together do not come back at the same moment", () => {
  vi.mocked(Math.random).mockReturnValue(0);
  expect(new TerminalRetryDelay().next()).toBe(500);
});

test("only a stream that worked makes the waits short again", () => {
  const delay = new TerminalRetryDelay();
  waits(delay, 15);
  delay.live();
  vi.advanceTimersByTime(1_000);
  expect(delay.next()).toBe(30_000);
  delay.live();
  vi.advanceTimersByTime(5_000);
  expect(delay.next()).toBe(1_000);
});

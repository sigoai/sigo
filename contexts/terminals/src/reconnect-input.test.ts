import { expect, it, vi } from "vitest";

import { ReconnectInput } from "./reconnect-input.ts";

it("expires the batch on wake even if the timer has not run", () => {
  vi.useFakeTimers();
  try {
    const notice = vi.fn();
    const queue = new ReconnectInput(notice);
    queue.push(Uint8Array.of(1));
    vi.setSystemTime(Date.now() + 10_000);
    expect(queue.pending).toBe(false);
    expect(queue.drain()).toHaveLength(0);
    expect(notice).toHaveBeenCalledExactlyOnceWith("expired");
    vi.advanceTimersByTime(10_000);
    expect(notice).toHaveBeenCalledTimes(1);
  } finally {
    vi.useRealTimers();
  }
});

it("checks the age again between requesting control and sending the batch", () => {
  vi.useFakeTimers();
  try {
    const notice = vi.fn();
    const queue = new ReconnectInput(notice);
    queue.push(Uint8Array.of(1));
    vi.advanceTimersByTime(9_999);
    queue.push(Uint8Array.of(2));
    expect(queue.pending).toBe(true);
    vi.setSystemTime(Date.now() + 1);
    expect(queue.drain()).toHaveLength(0);
    expect(notice).toHaveBeenCalledExactlyOnceWith("expired");
    queue.push(Uint8Array.of(3));
    expect(queue.drain()).toEqual(Uint8Array.of(3));
  } finally {
    vi.useRealTimers();
  }
});

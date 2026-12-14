import { afterEach, describe, expect, it, vi } from "vitest";

describe("animation frame test polyfill", () => {
  afterEach(() => {
    vi.useRealTimers();
  });

  it("returns distinct positive numeric handles and delivers a timestamp", async () => {
    const timestamps: number[] = [];

    const first = requestAnimationFrame((time) => {
      timestamps.push(time);
    });
    const second = requestAnimationFrame((time) => {
      timestamps.push(time);
    });

    expect(typeof first).toBe("number");
    expect(typeof second).toBe("number");
    expect(Number.isInteger(first) && first > 0).toBe(true);
    expect(Number.isInteger(second) && second > 0).toBe(true);
    expect(second).not.toBe(first);

    await vi.waitFor(() => {
      expect(timestamps).toHaveLength(2);
    });
    expect(typeof timestamps[0]).toBe("number");
    expect(typeof timestamps[1]).toBe("number");
  });

  it("cancels scheduled frames and ignores unknown handles under fake timers", () => {
    vi.useFakeTimers();

    const cancelled = vi.fn();
    const kept = vi.fn();

    const cancelledHandle = requestAnimationFrame(cancelled);
    requestAnimationFrame(kept);

    cancelAnimationFrame(cancelledHandle);
    cancelAnimationFrame(cancelledHandle);
    cancelAnimationFrame(999_999);

    vi.runAllTimers();

    expect(cancelled).not.toHaveBeenCalled();
    expect(kept).toHaveBeenCalledTimes(1);
  });
});

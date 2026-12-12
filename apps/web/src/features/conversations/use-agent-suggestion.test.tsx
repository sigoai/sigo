import { SUGGESTION_READS_MS, useAgentSuggestion } from "@sigo/conversations/headless";
import { act, renderHook } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, test, vi } from "vitest";

beforeEach(() => vi.useFakeTimers());
afterEach(() => vi.useRealTimers());

const after = (ms: number) => act(() => vi.advanceTimersByTimeAsync(ms));

describe("useAgentSuggestion (decision 0127)", () => {
  test("reads the agent's input a few times once it is free, and stops at the first suggestion", async () => {
    const read = vi
      .fn<() => Promise<string | undefined>>()
      .mockResolvedValueOnce(undefined)
      .mockResolvedValue("run the tests");
    const { result } = renderHook(() => useAgentSuggestion(read, { free: true, turn: "a1" }));
    await after(1000);
    expect(read).toHaveBeenCalledOnce();
    expect(result.current).toBeUndefined();
    await after(2000);
    expect(result.current).toBe("run the tests");
    await after(60_000);
    expect(read).toHaveBeenCalledTimes(2);
  });

  test("never reads while the agent works, and a new entry asks again for the next turn", async () => {
    const read = vi.fn(async () => "commit it");
    const { result, rerender } = renderHook(
      ({ free, turn }) => useAgentSuggestion(read, { free, turn }),
      { initialProps: { free: false, turn: "a1" } },
    );
    await after(60_000);
    expect(read).not.toHaveBeenCalled();
    rerender({ free: true, turn: "a1" });
    await after(1000);
    expect(result.current).toBe("commit it");
    rerender({ free: true, turn: "a2" });
    expect(result.current).toBeUndefined();
    await after(1000);
    expect(result.current).toBe("commit it");
    expect(read).toHaveBeenCalledTimes(2);
  });

  test("gives up after its last read when the agent suggests nothing", async () => {
    const read = vi.fn(async () => undefined);
    renderHook(() => useAgentSuggestion(read, { free: true, turn: "a1" }));
    await after(10 * 60_000);
    expect(read).toHaveBeenCalledTimes(SUGGESTION_READS_MS.length);
  });
});

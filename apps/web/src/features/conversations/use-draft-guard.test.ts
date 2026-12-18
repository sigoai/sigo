import { useDraftGuard } from "@sigo/conversations/headless";
import { act, renderHook } from "@testing-library/react";
import { describe, expect, it, vi } from "vitest";

describe("useDraftGuard (SIGO-1037)", () => {
  it("suspends on has_draft and replaces with replaceDraft: true when confirmed", async () => {
    const send = vi
      .fn<Parameters<typeof useDraftGuard>[0]["send"]>()
      .mockResolvedValueOnce({ ok: false, reason: "has_draft", draft: "unfinished terminal text" })
      .mockResolvedValueOnce("sent");
    const onTerminal = vi.fn();
    const onFailure = vi.fn();
    const onSent = vi.fn();

    const { result } = renderHook(() =>
      useDraftGuard<string>({ send, onTerminal, onFailure, onSent }),
    );

    let settled: boolean | undefined;
    const pending = result.current.send("from chat", "payload-1").then((ok) => {
      settled = ok;
      return ok;
    });

    await vi.waitFor(() => expect(result.current.draft).toBe("unfinished terminal text"));
    expect(settled).toBeUndefined();

    await act(async () => {
      await result.current.replace();
    });

    expect(await pending).toBe(true);
    expect(send).toHaveBeenNthCalledWith(2, "from chat", { replaceDraft: true });
    expect(onSent).toHaveBeenCalledWith("payload-1");
    expect(result.current.draft).toBeUndefined();
    expect(onFailure).not.toHaveBeenCalled();
  });

  it("defers openTerminal when requested and cancels the timer on unmount", async () => {
    vi.useFakeTimers();
    try {
      const send = vi
        .fn<Parameters<typeof useDraftGuard>[0]["send"]>()
        .mockResolvedValueOnce({ ok: false, reason: "has_draft", draft: "keep me" });
      const onTerminal = vi.fn();
      const onFailure = vi.fn();

      const { result, unmount } = renderHook(() =>
        useDraftGuard({ send, onTerminal, onFailure, deferOpenTerminal: true }),
      );

      let pending!: Promise<boolean>;
      await act(async () => {
        pending = result.current.send("new msg");
        await Promise.resolve();
      });
      expect(result.current.draft).toBe("keep me");

      act(() => {
        result.current.openTerminal();
      });
      expect(await pending).toBe(false);
      expect(onTerminal).not.toHaveBeenCalled();

      // Unmounting before the deferred timer fires must cancel it cleanly.
      unmount();
      vi.runAllTimers();
      expect(onTerminal).not.toHaveBeenCalled();
    } finally {
      vi.useRealTimers();
    }
  });

  it("resolves any pending draft conflict as false on unmount", async () => {
    const send = vi
      .fn<Parameters<typeof useDraftGuard>[0]["send"]>()
      .mockResolvedValueOnce({ ok: false, reason: "has_draft", draft: "pending draft" });
    const { result, unmount } = renderHook(() =>
      useDraftGuard({ send, onTerminal: vi.fn(), onFailure: vi.fn() }),
    );

    const pending = result.current.send("hello");
    await vi.waitFor(() => expect(result.current.draft).toBe("pending draft"));

    unmount();
    expect(await pending).toBe(false);
  });
});

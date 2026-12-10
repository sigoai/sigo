import { act, render, screen } from "@testing-library/react";
import { afterEach, describe, expect, test, vi } from "vitest";

import { useNow } from "./use-now.ts";
import { createWorkbenchStores, WorkbenchStoresProvider } from "./workbench-stores.tsx";

describe("useNow", () => {
  afterEach(() => {
    vi.useRealTimers();
  });

  test("registers zero timers when disabled, shares one minute-aligned timer across active subscribers, and cleans up when idle", () => {
    vi.useFakeTimers();
    vi.setSystemTime(1_000_000);

    function ClockProbe({ id, enabled }: { id: string; enabled: boolean }) {
      const now = useNow(enabled);
      return <span data-testid={id}>{now}</span>;
    }

    const stores = createWorkbenchStores();
    const { rerender, unmount } = render(
      <div>
        <ClockProbe id="a" enabled={false} />
        <ClockProbe id="b" enabled={false} />
      </div>,
      {
        wrapper: ({ children }) => (
          <WorkbenchStoresProvider stores={stores}>{children}</WorkbenchStoresProvider>
        ),
      },
    );

    // Zero timers when all panes are online (enabled = false).
    expect(vi.getTimerCount()).toBe(0);

    // Activate two subscribers at t = 1_015_000: frame 0 synchronously reads the current timestamp and shares 1 timer.
    vi.setSystemTime(1_015_000);
    rerender(
      <div>
        <ClockProbe id="a" enabled />
        <ClockProbe id="b" enabled />
      </div>,
    );
    expect(vi.getTimerCount()).toBe(1);
    expect(screen.getByTestId("a")).toHaveTextContent("1015000");
    expect(screen.getByTestId("b")).toHaveTextContent("1015000");

    // The next minute boundary after 1_015_000 is 1_020_000: no update during the quiet seconds before it.
    act(() => {
      vi.advanceTimersByTime(4_999);
    });
    expect(screen.getByTestId("a")).toHaveTextContent("1015000");
    act(() => {
      vi.advanceTimersByTime(1);
    });
    expect(screen.getByTestId("a")).toHaveTextContent("1020000");
    expect(screen.getByTestId("b")).toHaveTextContent("1020000");
    expect(vi.getTimerCount()).toBe(1);

    // Disable all subscribers: shared timer is cleared immediately.
    rerender(
      <div>
        <ClockProbe id="a" enabled={false} />
        <ClockProbe id="b" enabled={false} />
      </div>,
    );
    expect(vi.getTimerCount()).toBe(0);

    unmount();
    expect(vi.getTimerCount()).toBe(0);
  });

  test("wakes once per minute boundary while quiet and stops rendering subscribers in between", () => {
    vi.useFakeTimers();
    vi.setSystemTime(1_000_000);
    const stores = createWorkbenchStores();
    let renders = 0;
    function MinuteProbe() {
      renders += 1;
      return <span data-testid="minute">{useNow()}</span>;
    }
    render(
      <WorkbenchStoresProvider stores={stores}>
        <MinuteProbe />
      </WorkbenchStoresProvider>,
    );
    const afterMount = renders;
    // Two full minutes from 1_000_000, one second per commit, cross the 1_020_000 and 1_080_000 boundaries only.
    for (let second = 0; second < 120; second += 1)
      act(() => {
        vi.advanceTimersByTime(1_000);
      });
    expect(renders - afterMount).toBe(2);
    expect(screen.getByTestId("minute")).toHaveTextContent("1080000");
  });

  test("ticks every second only while a second-precision subscriber is mounted, then returns to minute sleep", () => {
    vi.useFakeTimers();
    vi.setSystemTime(1_000_000);
    const stores = createWorkbenchStores();
    function SecondProbe() {
      return <span data-testid="second">{useNow(true, "second")}</span>;
    }
    function MinuteProbe() {
      return <span data-testid="minute">{useNow()}</span>;
    }
    const { rerender } = render(
      <WorkbenchStoresProvider stores={stores}>
        <MinuteProbe />
        <SecondProbe />
      </WorkbenchStoresProvider>,
    );
    act(() => {
      vi.advanceTimersByTime(1_000);
    });
    expect(screen.getByTestId("second")).toHaveTextContent("1001000");
    act(() => {
      vi.advanceTimersByTime(1_000);
    });
    expect(screen.getByTestId("second")).toHaveTextContent("1002000");
    expect(vi.getTimerCount()).toBe(1);

    rerender(
      <WorkbenchStoresProvider stores={stores}>
        <MinuteProbe />
      </WorkbenchStoresProvider>,
    );
    // Back to minute precision: quiet until the 1_020_000 boundary.
    act(() => {
      vi.advanceTimersByTime(17_999);
    });
    expect(screen.getByTestId("minute")).toHaveTextContent("1002000");
    act(() => {
      vi.advanceTimersByTime(1);
    });
    expect(screen.getByTestId("minute")).toHaveTextContent("1020000");
    expect(vi.getTimerCount()).toBe(1);
  });
});

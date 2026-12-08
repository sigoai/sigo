import { act, render, screen } from "@testing-library/react";
import { afterEach, describe, expect, test, vi } from "vitest";

import { useNow } from "./use-now.ts";
import { createWorkbenchStores, WorkbenchStoresProvider } from "./workbench-stores.tsx";

describe("useNow", () => {
  afterEach(() => {
    vi.useRealTimers();
  });

  test("registers zero timers when disabled, shares one second timer across active subscribers, and cleans up when idle", () => {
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

    // Activate two subscribers at t = 1_015_000: frame 0 synchronously reads the current timestamp and shares 1 interval.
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

    // Advance one second: both subscribers tick together from the single shared interval.
    act(() => {
      vi.advanceTimersByTime(1_000);
    });
    expect(screen.getByTestId("a")).toHaveTextContent("1016000");
    expect(screen.getByTestId("b")).toHaveTextContent("1016000");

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
});

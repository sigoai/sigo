import { act, render, screen } from "@testing-library/react";
import { afterEach, describe, expect, it } from "vitest";

import { AutoHeight } from "./auto-height.tsx";

const OriginalObserver = globalThis.ResizeObserver;

afterEach(() => {
  globalThis.ResizeObserver = OriginalObserver;
});

describe("AutoHeight", () => {
  it("量到内层高度后把外框写成数值 height", () => {
    let callback: ResizeObserverCallback | undefined;
    class TestObserver implements ResizeObserver {
      constructor(next: ResizeObserverCallback) {
        callback = next;
      }
      observe() {}
      unobserve() {}
      disconnect() {}
    }
    globalThis.ResizeObserver = TestObserver;

    const { container } = render(
      <AutoHeight>
        <p>first</p>
      </AutoHeight>,
    );
    const root = container.querySelector<HTMLElement>("[data-slot=auto-height]");
    expect(root?.style.height).toBe("");

    act(() => {
      callback?.(
        [
          {
            borderBoxSize: [{ blockSize: 120 }],
            contentRect: { height: 120 },
          } as unknown as ResizeObserverEntry,
        ],
        {} as ResizeObserver,
      );
    });

    expect(root?.style.height).toBe("120px");
    expect(screen.getByText("first")).toBeInTheDocument();
  });

  it("内容替换时只更新高度，不丢子节点", () => {
    const { rerender, container } = render(
      <AutoHeight>
        <p>first</p>
      </AutoHeight>,
    );
    rerender(
      <AutoHeight>
        <p>second</p>
      </AutoHeight>,
    );

    expect(screen.queryByText("first")).not.toBeInTheDocument();
    expect(screen.getByText("second")).toBeInTheDocument();
    expect(container.querySelector("[data-slot=auto-height]")).not.toBeNull();
  });
});

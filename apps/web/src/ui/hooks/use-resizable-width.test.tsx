import { act, renderHook } from "@testing-library/react";
import { describe, expect, it, vi } from "vitest";

import { useResizableWidth } from "./use-resizable-width.ts";

interface Props {
  readonly value: string | null;
  readonly onValueCommit?: (value: string) => void;
}

function useHarness({ value, onValueCommit }: Props) {
  return useResizableWidth({
    defaultWidth: "25%",
    minWidth: 270,
    maxWidth: 480,
    value,
    ...(onValueCommit ? { onValueCommit } : {}),
  });
}

describe("useResizableWidth", () => {
  it("受控 value 回到 null 时立即回默认宽度", () => {
    const initialProps: Props = { value: "400px" };
    const { result, rerender } = renderHook((props: Props) => useHarness(props), {
      initialProps,
    });
    expect(result.current.width).toBe("400px");

    rerender({ value: null });

    expect(result.current.width).toBe("clamp(270px, 25%, 480px)");
  });

  it("拖拽松手才回写一次新宽度，未移动不回写", () => {
    const onValueCommit = vi.fn();
    const { result } = renderHook((props: Props) => useHarness(props), {
      initialProps: { value: null, onValueCommit },
    });
    const parent = document.createElement("div");
    const container = document.createElement("div");
    parent.append(container);
    Object.defineProperty(parent, "clientWidth", { value: 1000 });
    Object.defineProperty(container, "clientWidth", { value: 300 });
    result.current.containerRef.current = container;
    const mouseDown = (clientX: number) =>
      ({ clientX, preventDefault: () => undefined }) as unknown as React.MouseEvent;

    act(() => result.current.handleMouseDown(mouseDown(500)));
    act(() => document.dispatchEvent(new MouseEvent("mouseup")));
    expect(onValueCommit).not.toHaveBeenCalled();

    act(() => result.current.handleMouseDown(mouseDown(500)));
    act(() => document.dispatchEvent(new MouseEvent("mousemove", { clientX: 450 })));
    act(() => document.dispatchEvent(new MouseEvent("mouseup")));

    expect(onValueCommit).toHaveBeenCalledTimes(1);
    expect(onValueCommit).toHaveBeenCalledWith("35.00%");
  });
});

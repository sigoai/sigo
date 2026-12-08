import { act, renderHook } from "@testing-library/react";
import { describe, expect, it, vi } from "vitest";

import { useResizableHeight } from "./use-resizable-height.ts";

interface Props {
  readonly value: string | null;
  readonly onValueCommit?: (value: string) => void;
}

function useHarness({ value, onValueCommit }: Props) {
  return useResizableHeight({
    defaultHeight: "40%",
    minHeight: 200,
    maxHeight: 600,
    usePercentage: true,
    value,
    ...(onValueCommit ? { onValueCommit } : {}),
  });
}

describe("useResizableHeight", () => {
  it("受控 value 缺省时按默认百分比夹紧", () => {
    const { result } = renderHook((props: Props) => useHarness(props), {
      initialProps: { value: null },
    });
    expect(result.current.height).toBe("clamp(200px, 40%, 600px)");
  });

  it("拖拽结束后按父容器高度回写百分比", () => {
    const onValueCommit = vi.fn();
    const { result } = renderHook((props: Props) => useHarness(props), {
      initialProps: { value: null, onValueCommit },
    });
    const parent = document.createElement("div");
    const container = document.createElement("div");
    parent.append(container);
    Object.defineProperty(parent, "clientHeight", { value: 1000 });
    Object.defineProperty(container, "clientHeight", { value: 400 });
    result.current.containerRef.current = container;
    const mouseDown = (clientY: number) =>
      ({ clientY, preventDefault: () => undefined }) as unknown as React.MouseEvent;

    act(() => result.current.handleMouseDown(mouseDown(200)));
    act(() => document.dispatchEvent(new MouseEvent("mouseup")));
    expect(onValueCommit).not.toHaveBeenCalled();

    act(() => result.current.handleMouseDown(mouseDown(200)));
    act(() => document.dispatchEvent(new MouseEvent("mousemove", { clientY: 260 })));
    act(() => document.dispatchEvent(new MouseEvent("mouseup")));

    expect(onValueCommit).toHaveBeenCalledTimes(1);
    expect(onValueCommit).toHaveBeenCalledWith("46.00%");
  });

  it("拖拽中标记 isDragging 并锁行光标", () => {
    const { result } = renderHook((props: Props) => useHarness(props), {
      initialProps: { value: null },
    });
    const container = document.createElement("div");
    result.current.containerRef.current = container;

    act(() =>
      result.current.handleMouseDown({
        clientY: 20,
        preventDefault: () => undefined,
      } as unknown as React.MouseEvent),
    );
    expect(result.current.isDragging).toBe(true);
    expect(document.body.style.cursor).toBe("row-resize");

    act(() => document.dispatchEvent(new MouseEvent("mouseup")));
    expect(result.current.isDragging).toBe(false);
    expect(document.body.style.cursor).toBe("default");
  });
});

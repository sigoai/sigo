import { fireEvent, render } from "@testing-library/react";
import { describe, expect, it } from "vitest";

import { useDraggable } from "./use-draggable.ts";

function Harness({ enabled = true }: { enabled?: boolean }) {
  const { contentRef } = useDraggable(enabled);
  return (
    <div data-testid="parent">
      <div ref={contentRef} data-testid="content">
        <div data-slot="dialog-header" data-testid="handle">
          <button type="button" data-testid="inner-button">
            action
          </button>
        </div>
        <p>body</p>
      </div>
    </div>
  );
}

function sizeContent() {
  const parent = document.querySelector<HTMLElement>("[data-testid=parent]");
  const content = document.querySelector<HTMLElement>("[data-testid=content]");
  const handle = document.querySelector<HTMLElement>("[data-testid=handle]");
  if (!parent || !content || !handle) throw new Error("missing nodes");
  Object.defineProperty(parent, "clientWidth", { value: 500 });
  Object.defineProperty(parent, "clientHeight", { value: 400 });
  Object.defineProperty(content, "offsetWidth", { value: 100 });
  Object.defineProperty(content, "offsetHeight", { value: 80 });
  Object.defineProperty(content, "offsetLeft", { value: 0 });
  Object.defineProperty(content, "offsetTop", { value: 0 });
  return { content, handle };
}

describe("useDraggable", () => {
  it("在标题栏按下并移动时把位移写进 transform", () => {
    render(<Harness />);
    const { content, handle } = sizeContent();

    fireEvent.pointerDown(handle, { button: 0, clientX: 10, clientY: 10, pointerId: 1 });
    fireEvent.pointerMove(handle, { clientX: 30, clientY: 25, pointerId: 1 });

    expect(content.style.transform).toBe("translate(20px, 15px)");
  });

  it("命中交互元素时不启动拖拽", () => {
    render(<Harness />);
    const { content } = sizeContent();
    const button = document.querySelector<HTMLElement>("[data-testid=inner-button]");
    if (!button) throw new Error("missing button");

    fireEvent.pointerDown(button, { button: 0, clientX: 10, clientY: 10, pointerId: 1 });
    fireEvent.pointerMove(button, { clientX: 60, clientY: 60, pointerId: 1 });

    expect(content.style.transform).toBe("");
  });

  it("enabled=false 时只清理不绑定", () => {
    render(<Harness enabled={false} />);
    const { content, handle } = sizeContent();

    fireEvent.pointerDown(handle, { button: 0, clientX: 10, clientY: 10, pointerId: 1 });
    fireEvent.pointerMove(handle, { clientX: 40, clientY: 40, pointerId: 1 });

    expect(content.style.transform).toBe("");
  });
});

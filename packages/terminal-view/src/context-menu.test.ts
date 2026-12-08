import { afterEach, describe, expect, test } from "vitest";
import { userEvent } from "vitest/browser";

import { mountForTest, nextFrame } from "./testing/fixture.ts";
import type { Mounted } from "./testing/fixture.ts";
import { canvasOf, cellPoint, drag, mouseAt, textareaOf } from "./testing/pointer.ts";

let mounted: Mounted | undefined;
afterEach(() => {
  mounted?.cleanup();
  mounted = undefined;
});

/** Two steps before the browser's native context menu opens: right mousedown, then dispatch contextmenu on the element at the hit point. */
function rightClick(m: Mounted, col: number, row: number) {
  const point = cellPoint(m, col, row);
  mouseAt(canvasOf(m), "mousedown", point, { button: 2 });
  const target = document.elementFromPoint(point.x, point.y) ?? canvasOf(m);
  const menu = mouseAt(target, "contextmenu", point, { button: 2 });
  return { point, menu };
}

function focusables(m: Mounted) {
  return m.host.querySelectorAll("textarea, input, button, [tabindex], [contenteditable]");
}

describe("右键菜单", () => {
  test("右键时唯一输入框移到鼠标下并全选选中文本，原生菜单不被拦截", async () => {
    mounted = await mountForTest();
    const m = mounted;
    await m.write("hello world");
    drag(m, [6, 0], [10, 0]);

    const { point, menu } = rightClick(m, 8, 0);
    const textarea = textareaOf(m);

    expect(menu.defaultPrevented).toBe(false);
    expect(document.elementFromPoint(point.x, point.y)).toBe(textarea);
    expect(document.activeElement).toBe(textarea);
    expect(textarea.value.slice(textarea.selectionStart, textarea.selectionEnd)).toBe("world");
    expect(focusables(m)).toHaveLength(1);
  });

  test("菜单关闭后输入框回到光标格、内容清空，焦点仍在同一个输入框", async () => {
    mounted = await mountForTest();
    const m = mounted;
    await m.write("hello");
    await nextFrame();
    const textarea = textareaOf(m);
    const caret = { left: textarea.style.left, top: textarea.style.top };
    drag(m, [0, 0], [4, 0]);

    rightClick(m, 2, 3);
    expect(textarea.style.top).not.toBe(caret.top);
    // User clicks back into the terminal after closing the menu.
    mouseAt(canvasOf(m), "mousedown", cellPoint(m, 1, 1));
    mouseAt(canvasOf(m), "mouseup", cellPoint(m, 1, 1));
    await nextFrame();

    expect(document.activeElement).toBe(textarea);
    expect(textarea.value).toBe("");
    expect({ left: textarea.style.left, top: textarea.style.top }).toEqual(caret);
    expect(getComputedStyle(textarea).pointerEvents).toBe("none");
    expect(focusables(m)).toHaveLength(1);
  });

  test("菜单关闭后输入框重新贴住光标格，之后光标移动也继续跟随", async () => {
    mounted = await mountForTest();
    const m = mounted;
    await m.write("hello");
    await nextFrame();
    const textarea = textareaOf(m);
    const { width, height } = m.view.cellSize;
    const caretAt = () => ({
      left: Number.parseFloat(textarea.style.left),
      top: Number.parseFloat(textarea.style.top),
    });

    rightClick(m, 15, 4);
    // Output arrives while the menu is open; the input element stays anchored at the pointer instead of snapping back to the cursor cell.
    await m.write("!");
    await nextFrame();
    expect(caretAt()).not.toEqual({ left: 6 * width, top: 0 });
    // Menu closed (same for any dismissal other than blur): first key press after pressing Esc to close the menu.
    textarea.dispatchEvent(new KeyboardEvent("keydown", { key: "Shift", bubbles: true }));
    expect(caretAt()).toEqual({ left: 6 * width, top: 0 });
    expect(textarea.style.position).toBe("absolute");

    await m.write("\r\nab");
    await nextFrame();
    expect(caretAt()).toEqual({ left: 2 * width, top: height });
    expect(document.activeElement).toBe(textarea);
    expect(focusables(m)).toHaveLength(1);
  });

  test("菜单关闭后直接打字：按键照常送出，输入框归位", async () => {
    mounted = await mountForTest();
    const m = mounted;
    const textarea = textareaOf(m);
    rightClick(m, 3, 2);
    await userEvent.keyboard("a");
    expect(m.inputs).toEqual([{ kind: "key", data: "a" }]);
    expect(textarea.value).toBe("");
    expect(getComputedStyle(textarea).pointerEvents).toBe("none");
    expect(document.activeElement).toBe(textarea);
  });

  test("菜单里的粘贴以粘贴方式送出，之后输入框归位", async () => {
    mounted = await mountForTest();
    const m = mounted;
    const textarea = textareaOf(m);
    rightClick(m, 3, 2);
    const clipboardData = new DataTransfer();
    clipboardData.setData("text/plain", "pasted");
    textarea.dispatchEvent(
      new ClipboardEvent("paste", { bubbles: true, cancelable: true, clipboardData }),
    );
    await Promise.resolve();
    expect(m.inputs).toEqual([{ kind: "paste", data: "pasted" }]);
    expect(textarea.value).toBe("");
    expect(document.activeElement).toBe(textarea);
  });

  test("销毁时还在菜单准备态也不留下文档监听", async () => {
    mounted = await mountForTest();
    rightClick(mounted, 1, 1);
    mounted.cleanup();
    mounted = undefined;
    // Any leftover document mousedown listener would access the disposed view and throw.
    expect(() => mouseAt(document.body, "mousedown", { x: 1, y: 1 })).not.toThrow();
  });
});

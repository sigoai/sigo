import { afterEach, describe, expect, test } from "vitest";

import { mountForTest, nextFrame } from "./testing/fixture.ts";
import type { Mounted } from "./testing/fixture.ts";
import {
  canvasOf,
  cellPoint,
  click,
  copyFrom,
  drag,
  mouseAt,
  textareaOf,
} from "./testing/pointer.ts";

let mounted: Mounted | undefined;
afterEach(() => {
  mounted?.cleanup();
  mounted = undefined;
});

const SELECTION = "#00ff00";

async function mountWithText(text: string) {
  mounted = await mountForTest({
    appearance: {
      fontFamily: "monospace",
      fontSize: 16,
      theme: { background: "#101010", foreground: "#f0f0f0", selectionBackground: SELECTION },
    },
  });
  await mounted.write(text);
  await nextFrame();
  return mounted;
}

describe("选区", () => {
  test("跨行拖选：选区文本正确，高亮交给渲染器，并发出选区事件", async () => {
    const m = await mountWithText("hello world\r\nsecond line");
    const events: string[] = [];
    m.view.on("selection", (text) => events.push(text));

    drag(m, [6, 0], [5, 1]);
    await nextFrame();

    expect(m.view.getSelection()).toBe("world\nsecond");
    expect(events).toEqual(["world\nsecond"]);
    // Highlighting is drawn by the renderer: its overlay carries selection in viewport coordinates and its look carries the theme's selection background.
    expect(m.renderer.layer?.selection).toEqual({
      startRow: 0,
      startCol: 6,
      endRow: 1,
      endCol: 5,
      rectangle: false,
    });
    expect(m.renderer.last?.selectionBackground).toBe(0x00ff00);
  });

  test("反向拖选与正向结果一致", async () => {
    const m = await mountWithText("hello world");
    drag(m, [10, 0], [6, 0]);
    expect(m.view.getSelection()).toBe("world");
  });

  test("复制得到与选区相同的文本；无选区时不接管复制", async () => {
    const m = await mountWithText("hello world\r\nsecond line");
    expect(copyFrom(textareaOf(m))).toBe("");
    drag(m, [0, 0], [4, 1]);
    expect(copyFrom(textareaOf(m))).toBe("hello world\nsecon");
  });

  test("宽字符整字选中，不在字间插空格", async () => {
    const m = await mountWithText("中文ab");
    drag(m, [0, 0], [5, 0]);
    expect(m.view.getSelection()).toBe("中文ab");
  });

  test("回看历史里的内容也能选中", async () => {
    const m = await mountWithText(
      Array.from({ length: 12 }, (_, index) => `line${index}`).join("\r\n"),
    );
    m.view.scrollTo(7);
    await nextFrame();
    drag(m, [0, 0], [4, 0]);
    expect(m.view.getSelection()).toBe("line0");
  });

  test("双击选词、三击选行", async () => {
    const m = await mountWithText("foo bar-baz qux");
    const canvas = canvasOf(m);
    const point = cellPoint(m, 6, 0);
    mouseAt(canvas, "mousedown", point, { detail: 2 });
    mouseAt(canvas, "mouseup", point, { detail: 2 });
    expect(m.view.getSelection()).toBe("bar-baz");
    mouseAt(canvas, "mousedown", point, { detail: 3 });
    mouseAt(canvas, "mouseup", point, { detail: 3 });
    expect(m.view.getSelection()).toBe("foo bar-baz qux");
  });

  test("单击清除选区并发出空选区事件，焦点仍在唯一输入框", async () => {
    const m = await mountWithText("hello world");
    drag(m, [0, 0], [4, 0]);
    const events: string[] = [];
    m.view.on("selection", (text) => events.push(text));

    click(m, 2, 0);

    expect(m.view.getSelection()).toBe("");
    expect(events).toEqual([""]);
    expect(document.activeElement).toBe(textareaOf(m));
  });

  test("clearSelection 清掉选区", async () => {
    const m = await mountWithText("hello world");
    drag(m, [0, 0], [4, 0]);
    m.view.clearSelection();
    expect(m.view.getSelection()).toBe("");
  });
});

describe("拖选越过边缘", () => {
  test("拖到视图上方时自动向上滚动并扩展选区，松开后停止", async () => {
    const m = await mountWithText(
      Array.from({ length: 12 }, (_, index) => `line${index}`).join("\r\n"),
    );
    const canvas = canvasOf(m);
    const top = canvas.getBoundingClientRect().top;
    mouseAt(canvas, "mousedown", cellPoint(m, 5, 4));
    mouseAt(document, "mousemove", { x: cellPoint(m, 0, 0).x, y: top - 20 }, { buttons: 1 });
    await expect.poll(() => m.view.getScroll().offset).toBeGreaterThanOrEqual(2);
    mouseAt(document, "mouseup", { x: cellPoint(m, 0, 0).x, y: top - 20 });
    const stopped = m.view.getScroll().offset;
    expect(m.view.getSelection().startsWith(`line${7 - stopped}`)).toBe(true);
    expect(m.view.getSelection().endsWith("line11")).toBe(true);
    await new Promise((resolve) => setTimeout(resolve, 150));
    expect(m.view.getScroll().offset).toBe(stopped);
  });
});

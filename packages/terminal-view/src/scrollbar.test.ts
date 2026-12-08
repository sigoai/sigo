import { afterEach, describe, expect, test } from "vitest";
import { userEvent } from "vitest/browser";

import { mountForTest, nextFrame } from "./testing/fixture.ts";
import type { Mounted } from "./testing/fixture.ts";
import { canvasOf, mouseAt } from "./testing/pointer.ts";
import type { ClientPoint } from "./testing/pointer.ts";

let mounted: Mounted | undefined;
afterEach(() => {
  mounted?.cleanup();
  mounted = undefined;
});

// Scrollbar on the right side of the screen: vertical strip 4px from the right edge, 8px wide (geometry in pointer/scrollbar.ts, shared with pointer hit-testing).
// Drawing belongs to the renderer; here we read the scrollbar overlay (position, opacity) pushed to it by the view.
function stripX(m: Mounted) {
  return canvasOf(m).getBoundingClientRect().right - 8;
}

/** Whether the scrollbar is currently visible (present in overlay with opacity > 0). */
function stripVisible(m: Mounted) {
  const bar = m.renderer.layer?.scrollbar;
  return !!bar && bar.opacity > 0;
}

/** Thumb center (viewport coordinates). */
function thumbCenter(m: Mounted): ClientPoint {
  const bar = m.renderer.layer?.scrollbar;
  if (!bar) throw new Error("图层里没有滚动条");
  const rect = canvasOf(m).getBoundingClientRect();
  return { x: stripX(m), y: rect.top + bar.thumbTop + bar.thumbHeight / 2 };
}

async function fillHistory(m: Mounted) {
  await m.write(Array.from({ length: 30 }, (_, index) => `L${index}`).join("\r\n"));
}

describe("滚动条", () => {
  test("有历史时指针移入出现、移出消失；没有历史时不出现", async () => {
    mounted = await mountForTest();
    await userEvent.hover(canvasOf(mounted));
    await nextFrame();
    expect(stripVisible(mounted)).toBe(false);

    await fillHistory(mounted);
    await nextFrame();
    expect(stripVisible(mounted)).toBe(true);

    await userEvent.unhover(canvasOf(mounted));
    mouseAt(mounted.host.firstElementChild!, "mouseleave", { x: 0, y: 0 });
    await nextFrame();
    expect(stripVisible(mounted)).toBe(false);
  });

  test("回看中即使指针不在上面也显示", async () => {
    mounted = await mountForTest();
    await fillHistory(mounted);
    mounted.view.scrollTo(4);
    await nextFrame();
    expect(stripVisible(mounted)).toBe(true);
  });

  test("拖动滑块到顶看到最早的历史，拖回底部回到最新；不产生选区或输入", async () => {
    mounted = await mountForTest();
    await fillHistory(mounted);
    await userEvent.hover(canvasOf(mounted));
    await nextFrame();
    const rect = canvasOf(mounted).getBoundingClientRect();
    const canvas = canvasOf(mounted);

    const start = thumbCenter(mounted);
    mouseAt(canvas, "mousedown", start);
    mouseAt(document, "mousemove", { x: start.x, y: rect.top - 50 }, { buttons: 1 });
    mouseAt(document, "mouseup", { x: start.x, y: rect.top - 50 });
    expect(mounted.view.getScroll().offset).toBe(25);
    await nextFrame();

    const top = thumbCenter(mounted);
    expect(top.y).toBeLessThan(start.y);
    mouseAt(canvas, "mousedown", top);
    mouseAt(document, "mousemove", { x: top.x, y: rect.bottom + 50 }, { buttons: 1 });
    mouseAt(document, "mouseup", { x: top.x, y: rect.bottom + 50 });
    expect(mounted.view.getScroll().offset).toBe(0);

    expect(mounted.view.getSelection()).toBe("");
    expect(mounted.inputs).toEqual([]);
  });

  test("拖动一半行程约回看一半历史", async () => {
    mounted = await mountForTest();
    await fillHistory(mounted);
    await userEvent.hover(canvasOf(mounted));
    await nextFrame();
    const canvas = canvasOf(mounted);
    const bottom = thumbCenter(mounted);
    mounted.view.scrollTo(25);
    await nextFrame();
    const top = thumbCenter(mounted);
    mounted.view.scrollTo(0);
    await nextFrame();

    mouseAt(canvas, "mousedown", bottom);
    mouseAt(document, "mousemove", { x: bottom.x, y: (bottom.y + top.y) / 2 }, { buttons: 1 });
    mouseAt(document, "mouseup", { x: bottom.x, y: (bottom.y + top.y) / 2 });
    const { offset } = mounted.view.getScroll();
    expect(offset).toBeGreaterThanOrEqual(11);
    expect(offset).toBeLessThanOrEqual(14);
  });

  test("点击滑块上方的轨道跳过去", async () => {
    mounted = await mountForTest();
    await fillHistory(mounted);
    await userEvent.hover(canvasOf(mounted));
    await nextFrame();
    const rect = canvasOf(mounted).getBoundingClientRect();
    const point = { x: stripX(mounted), y: rect.top + 6 };
    mouseAt(canvasOf(mounted), "mousedown", point);
    mouseAt(document, "mouseup", point);
    expect(mounted.view.getScroll().offset).toBeGreaterThan(20);
  });
});

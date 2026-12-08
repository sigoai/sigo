import { afterEach, describe, expect, test } from "vitest";

import { mountForTest, nextFrame } from "./testing/fixture.ts";
import type { Mounted } from "./testing/fixture.ts";

// SIGO-192: pixel-level smooth scrolling in scrollback. Expectations are hand-calculated from 30 numbered lines (L00..L29, 25 in scrollback) in a 5-row terminal.

let mounted: Mounted | undefined;
afterEach(() => {
  mounted?.cleanup();
  mounted = undefined;
});

async function filled() {
  const m = await mountForTest();
  mounted = m;
  await m.write(
    Array.from({ length: 30 }, (_, index) => `L${String(index).padStart(2, "0")}`).join("\r\n"),
  );
  await nextFrame();
  return m;
}

function wheel(m: Mounted, deltaY: number, deltaMode: number = WheelEvent.DOM_DELTA_PIXEL) {
  m.renderer.container?.dispatchEvent(
    new WheelEvent("wheel", { deltaY, deltaMode, bubbles: true, cancelable: true }),
  );
}

describe("平滑滚动", () => {
  test("不足一行的像素增量让视口停在两行之间：顶上多推一行历史，画面按像素下移", async () => {
    const m = await filled();
    const height = m.view.cellSize.height;
    wheel(m, -height * 0.25);
    await nextFrame();
    expect(m.view.getScroll().offset).toBe(0);
    // Exposes the bottom quarter of the most recent history row L24 at the top.
    expect(m.renderer.layer?.history?.rows).toBe(1);
    expect(m.renderer.layer?.history?.text).toBe("L24");
    expect(m.renderer.layer?.scroll).toBeCloseTo(height * 0.25, 5);

    // Scroll 1.5 more rows (1.75 total): integer offset is 1 row (viewport row 0 is L24) plus 0.75 rows up, exposing L23 at the top.
    wheel(m, -height * 1.5);
    await nextFrame();
    expect(m.view.getScroll().offset).toBe(1);
    expect(m.renderer.layer?.history?.text).toBe("L23L24");
    expect(m.renderer.layer?.scroll).toBeCloseTo(height * 0.75, 5);
  });

  test("滚回整行上时不再多推一行，停回底部时没有历史", async () => {
    const m = await filled();
    const height = m.view.cellSize.height;
    wheel(m, -height * 0.5);
    wheel(m, -height * 0.5);
    await nextFrame();
    expect(m.view.getScroll().offset).toBe(1);
    expect(m.renderer.layer?.history?.text).toBe("L24");
    expect(m.renderer.layer?.scroll).toBe(0);
    wheel(m, height);
    await nextFrame();
    expect(m.view.getScroll().offset).toBe(0);
    expect(m.renderer.layer?.history).toBeNull();
  });

  test("历史顶端停在整行上（没有更早的一行可露）", async () => {
    const m = await filled();
    wheel(m, -m.view.cellSize.height * 100.5);
    await nextFrame();
    expect(m.view.getScroll().offset).toBe(25);
    expect(m.renderer.layer?.scroll).toBe(0);
  });

  // Stopping mid-way between two lines is verified by timestamp in view-scroll.test.ts (ignoring real frame intervals); here we only verify the final settled state with view easing.
  test("按行的滚轮缓动过去，最后落到整行", async () => {
    const m = await filled();
    wheel(m, -3, WheelEvent.DOM_DELTA_LINE);
    // Wait by frame count (~15 frames at 60Hz) instead of wall clock: under high load frames slow down and advance farther per frame, requiring even fewer frames.
    for (let frame = 0; frame < 120 && m.view.getScroll().offset !== 3; frame += 1)
      await nextFrame();
    expect(m.view.getScroll().offset).toBe(3);
    await nextFrame();
    expect(m.renderer.layer?.scroll).toBe(0);
    expect(m.renderer.layer?.history?.text).toBe("L22L23L24");
  });

  test("回看中来了新输出：视口跟着下移，亚行位置不丢", async () => {
    const m = await filled();
    const height = m.view.cellSize.height;
    wheel(m, -height * 2.5);
    await m.write("\r\nnew1");
    await nextFrame();
    expect(m.view.getScroll().offset).toBe(3);
    expect(m.renderer.layer?.scroll).toBeCloseTo(height * 0.5, 5);
  });
});

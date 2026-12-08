import { afterEach, describe, expect, test } from "vitest";

import { mountForTest, nextFrame } from "./testing/fixture.ts";
import type { Mounted } from "./testing/fixture.ts";
import { cellRect, compose, focusedInputRect, resetSyntheticIme } from "./testing/ime.ts";

let mounted: Mounted | undefined;
afterEach(() => {
  mounted?.cleanup();
  mounted = undefined;
  resetSyntheticIme();
});

async function focused(options: Parameters<typeof mountForTest>[0] = {}) {
  mounted = await mountForTest(options);
  mounted.view.focus();
  return mounted;
}

describe("组合期间输入框贴住光标格", () => {
  test("行首", async () => {
    const m = await focused();
    await compose("ni");
    await nextFrame();
    expect(focusedInputRect(m)).toEqual(cellRect(m, 0, 0));
  });

  test("行中：写入后跟到新光标位置", async () => {
    const m = await focused();
    await m.write("abc\r\nde");
    await compose("ni");
    await nextFrame();
    expect(focusedInputRect(m)).toEqual(cellRect(m, 2, 1));
  });

  test("宽字符之后：每个汉字占 2 格", async () => {
    const m = await focused();
    await m.write("中文");
    await compose("ni");
    await nextFrame();
    expect(focusedInputRect(m)).toEqual(cellRect(m, 4, 0));
  });

  test("程序隐藏光标（DECTCEM）时仍取真实光标位置", async () => {
    const m = await focused();
    await m.write("\x1b[?25lab\x1b[3;6H");
    await compose("ni");
    await nextFrame();
    expect(focusedInputRect(m)).toEqual(cellRect(m, 5, 2));
  });

  test("组合期间光标随输出移动，输入框跟着走", async () => {
    const m = await focused();
    await compose("ni");
    await m.write("xyz");
    await nextFrame();
    expect(focusedInputRect(m)).toEqual(cellRect(m, 3, 0));
  });

  test("在回看历史中开始组合：视口回到底部，输入框贴住真实光标", async () => {
    const m = await focused();
    await m.write(Array.from({ length: 30 }, (_, index) => `L${index}`).join("\r\n"));
    m.view.scrollTo(10);
    await nextFrame();
    await compose("ni");
    await nextFrame();
    expect(m.view.getScroll().offset).toBe(0);
    // Last line "L29" is written on row 5 (index 4); the cursor sits right after it.
    expect(focusedInputRect(m)).toEqual(cellRect(m, 3, 4));
  });

  test("改字号后按新格子尺寸对齐", async () => {
    const m = await focused();
    await m.write("abcd");
    await compose("ni");
    m.view.setAppearance({ fontSize: 24 });
    await nextFrame();
    expect(focusedInputRect(m)).toEqual(cellRect(m, 4, 0));
    // Input font size matches the terminal so the OS candidate window aligns below the cursor cell at the same line height.
    const input = document.activeElement;
    if (!(input instanceof HTMLElement)) throw new Error("没有聚焦的输入元素");
    expect(getComputedStyle(input).fontSize).toBe("24px");
  });

  test("改行列后仍贴住光标", async () => {
    const m = await focused();
    await m.write("abcd\r\nef");
    await compose("ni");
    m.view.resize(40, 10);
    await nextFrame();
    expect(focusedInputRect(m)).toEqual(cellRect(m, 2, 1));
  });
});

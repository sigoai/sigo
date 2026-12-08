import { afterEach, describe, expect, test } from "vitest";
import { userEvent } from "vitest/browser";

import { mountForTest } from "./testing/fixture.ts";
import type { Mounted } from "./testing/fixture.ts";

let mounted: Mounted | undefined;
afterEach(() => {
  mounted?.cleanup();
  mounted = undefined;
});

function canvasOf(host: HTMLElement) {
  const screen = host.querySelector<HTMLElement>("[data-terminal-view] > div");
  if (!screen) throw new Error("视图里没有画面容器");
  return screen;
}

describe("焦点", () => {
  test("挂载容器及其子树都不是 contenteditable，挂载时不抢焦点", async () => {
    const outside = document.createElement("button");
    document.body.append(outside);
    outside.focus();
    mounted = await mountForTest();
    expect(mounted.host.isContentEditable).toBe(false);
    expect(mounted.host.querySelector("[contenteditable]")).toBeNull();
    expect(document.activeElement).toBe(outside);
    expect(mounted.view.hasFocus()).toBe(false);
    outside.remove();
  });

  test("鼠标点进和外部聚焦落到同一个隐藏输入框", async () => {
    mounted = await mountForTest({ label: "终端 t1 输入" });
    const { host, view } = mounted;

    await userEvent.click(canvasOf(host));
    const clicked = document.activeElement;
    expect(clicked).toBeInstanceOf(HTMLTextAreaElement);
    expect(host.contains(clicked)).toBe(true);
    expect(clicked?.getAttribute("aria-label")).toBe("终端 t1 输入");
    expect(view.hasFocus()).toBe(true);

    view.blur();
    expect(view.hasFocus()).toBe(false);
    expect(document.activeElement).not.toBe(clicked);

    view.focus();
    expect(document.activeElement).toBe(clicked);
    expect(host.querySelectorAll("textarea, input, [tabindex]")).toHaveLength(1);
  });

  test("销毁后视图从宿主里移除", async () => {
    mounted = await mountForTest();
    const { host, view } = mounted;
    view.dispose();
    expect(host.childElementCount).toBe(0);
    expect(() => view.focus()).toThrow("Terminal view has been disposed");
  });
});

describe("焦点上报（SIGO-193）", () => {
  test("输入框得到 / 失去焦点时发 focus 事件，重复的不再发", async () => {
    mounted = await mountForTest();
    const reports: boolean[] = [];
    mounted.view.on("focus", (focused) => reports.push(focused));
    mounted.view.focus();
    mounted.view.focus();
    mounted.view.blur();
    expect(reports).toEqual([true, false]);
  });
});

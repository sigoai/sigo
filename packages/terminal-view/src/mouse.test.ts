import { afterEach, describe, expect, test } from "vitest";

import { mountForTest } from "./testing/fixture.ts";
import type { Mounted } from "./testing/fixture.ts";
import { canvasOf, cellPoint, click, drag, mouseAt } from "./testing/pointer.ts";

let mounted: Mounted | undefined;
afterEach(() => {
  mounted?.cleanup();
  mounted = undefined;
});

function wheelAt(m: Mounted, col: number, row: number, lines: number, shiftKey = false) {
  const point = cellPoint(m, col, row);
  const event = new WheelEvent("wheel", {
    deltaY: lines * m.view.cellSize.height,
    deltaMode: WheelEvent.DOM_DELTA_PIXEL,
    clientX: point.x,
    clientY: point.y,
    shiftKey,
    bubbles: true,
    cancelable: true,
  });
  canvasOf(m).dispatchEvent(event);
  return event;
}

async function history(m: Mounted) {
  await m.write(Array.from({ length: 30 }, (_, index) => `L${index}`).join("\r\n"));
}

/**
 * Emitted mouse reports: action, button, cell (converted from pixels within the grid), and modifier bits (ctrl 2, alt 4).
 * Bytes are encoded by the host in the requested format (SIGO-186, expectations in packages/terminal-vt/src/mouse.test.ts);
 * the view only decides whether and what to report.
 */
function reports(m: Mounted) {
  const { width, height } = m.view.cellSize;
  return m.rawInputs
    .filter((input) => input.kind === "mouse")
    .map(({ data, mouse }) => [
      data,
      mouse?.action,
      mouse?.button,
      Math.floor((mouse?.x ?? -1) / width),
      Math.floor((mouse?.y ?? -1) / height),
      mouse?.mods,
    ]);
}

describe("鼠标上报", () => {
  test("画面缩小一半后，点击仍上报原终端的第三列第二行", async () => {
    mounted = await mountForTest({ externalScroll: true });
    mounted.host.style.transformOrigin = "top left";
    mounted.host.style.transform = "scale(0.5)";
    await mounted.write("\x1b[?1000h\x1b[?1006h");
    const canvas = canvasOf(mounted);
    const rect = canvas.getBoundingClientRect();
    const point = {
      x: rect.left + mounted.view.cellSize.width * 2.5 * 0.5,
      y: rect.top + mounted.view.cellSize.height * 1.5 * 0.5,
    };
    mouseAt(canvas, "mousedown", point, { button: 0 });
    mouseAt(canvas, "mouseup", point, { button: 0 });
    expect(reports(mounted)).toEqual([
      ["", "press", "left", 2, 1, 0],
      ["", "release", "left", 2, 1, 0],
    ]);
  });

  test("点击发按下与松开，位置落在点的格子，不建本地选区", async () => {
    mounted = await mountForTest();
    await mounted.write("\x1b[?1000h\x1b[?1006h");
    click(mounted, 2, 1);
    expect(reports(mounted)).toEqual([
      ["", "press", "left", 2, 1, 0],
      ["", "release", "left", 2, 1, 0],
    ]);
    expect(mounted.view.getSelection()).toBe("");
  });

  test("右键带 Ctrl、滚轮按行数报 wheelUp / wheelDown；程序接管右键不弹菜单", async () => {
    mounted = await mountForTest();
    await mounted.write("\x1b[?1000h\x1b[?1006h");
    const canvas = canvasOf(mounted);
    const point = cellPoint(mounted, 0, 0);
    const down = mouseAt(canvas, "mousedown", point, { button: 2, ctrlKey: true });
    mouseAt(canvas, "mouseup", point, { button: 2, ctrlKey: true });
    const menu = mouseAt(canvas, "contextmenu", point, { button: 2 });
    wheelAt(mounted, 4, 2, -2);
    wheelAt(mounted, 4, 2, 1);
    expect(down.defaultPrevented).toBe(true);
    expect(menu.defaultPrevented).toBe(true);
    expect(reports(mounted)).toEqual([
      ["", "press", "right", 0, 0, 2],
      ["", "release", "right", 0, 0, 2],
      ["", "press", "wheelUp", 4, 2, 0],
      ["", "press", "wheelUp", 4, 2, 0],
      ["", "press", "wheelDown", 4, 2, 0],
    ]);
  });

  test("按键拖动模式（1002）上报按住时的移动，普通模式（1000）不报", async () => {
    mounted = await mountForTest();
    await mounted.write("\x1b[?1000h\x1b[?1006h");
    drag(mounted, [0, 0], [3, 0]);
    expect(reports(mounted)).toEqual([
      ["", "press", "left", 0, 0, 0],
      ["", "release", "left", 3, 0, 0],
    ]);
    mounted.rawInputs.length = 0;
    await mounted.write("\x1b[?1002h");
    drag(mounted, [0, 0], [3, 0]);
    expect(reports(mounted)).toEqual([
      ["", "press", "left", 0, 0, 0],
      ["", "motion", "left", 3, 0, 0],
      ["", "release", "left", 3, 0, 0],
    ]);
  });

  test("任意移动模式（1003）不按键也上报移动", async () => {
    mounted = await mountForTest();
    await mounted.write("\x1b[?1003h\x1b[?1006h");
    mouseAt(canvasOf(mounted), "mousemove", cellPoint(mounted, 5, 2));
    expect(reports(mounted)).toEqual([["", "motion", undefined, 5, 2, 0]]);
  });

  test("按住 Shift 绕过上报，走本地选区", async () => {
    mounted = await mountForTest();
    await mounted.write("hello\x1b[?1000h\x1b[?1006h");
    drag(mounted, [0, 0], [4, 0], { shiftKey: true });
    expect(mounted.inputs).toEqual([]);
    expect(mounted.view.getSelection()).toBe("hello");
  });

  test("关闭上报后恢复本地选区与滚动", async () => {
    mounted = await mountForTest();
    await history(mounted);
    await mounted.write("\x1b[?1000h\x1b[?1006h");
    wheelAt(mounted, 0, 0, -2);
    expect(mounted.view.getScroll().offset).toBe(0);
    await mounted.write("\x1b[?1000l\x1b[?1006l");
    mounted.inputs.length = 0;

    wheelAt(mounted, 0, 0, -2);
    drag(mounted, [0, 0], [2, 0]);

    expect(mounted.inputs).toEqual([]);
    expect(mounted.view.getScroll().offset).toBe(2);
    expect(mounted.view.getSelection()).toBe("L23");
  });

  test("主屏鼠标上报启用时，触控板不足一行的滚动也不移动本地视口", async () => {
    mounted = await mountForTest({ externalScroll: true });
    await history(mounted);
    await mounted.write("\x1b[>5u\x1b[?1000h\x1b[?1006h");
    expect(wheelAt(mounted, 4, 2, -0.5).defaultPrevented).toBe(true);
    expect(reports(mounted)).toEqual([]);
    expect(wheelAt(mounted, 4, 2, -0.5).defaultPrevented).toBe(true);
    expect(reports(mounted)).toEqual([["", "press", "wheelUp", 4, 2, 0]]);
    expect(mounted.view.getScroll().offset).toBe(0);
    await mounted.write("\x1b[?1000l");
    expect(wheelAt(mounted, 4, 2, -0.5).defaultPrevented).toBe(false);
  });
});

test("Cmd mouse activity still reaches a reporting program for unavailable file links", async () => {
  mounted = await mountForTest({
    cols: 40,
    initial: "/tmp/missing\x1b[?1003h\x1b[?1006h",
    fileLinks: async () => false,
  });
  const canvas = canvasOf(mounted);
  mouseAt(canvas, "mousemove", cellPoint(mounted, 4, 1), { metaKey: true });
  mouseAt(canvas, "mousemove", cellPoint(mounted, 4, 0), { metaKey: true });
  click(mounted, 4, 0, { metaKey: true });
  expect(reports(mounted)).toEqual([
    ["", "motion", undefined, 4, 1, 0],
    ["", "motion", undefined, 4, 0, 0],
    ["", "press", "left", 4, 0, 0],
    ["", "release", "left", 4, 0, 0],
  ]);
});

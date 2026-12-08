import { afterEach, describe, expect, test } from "vitest";

import { InvalidTerminalAppearance } from "./index.ts";
import { mountForTest, nextFrame } from "./testing/fixture.ts";
import type { Mounted } from "./testing/fixture.ts";

let mounted: Mounted | undefined;
afterEach(() => {
  mounted?.cleanup();
  mounted = undefined;
});

/** CSS dimensions of the screen container handed to the renderer (the view lays out by grid and cells). */
function canvasSize(host: HTMLElement) {
  const screen = host.querySelector("[data-terminal-view] > div");
  if (!screen) throw new Error("视图里没有画面容器");
  const { width, height } = screen.getBoundingClientRect();
  return { width, height };
}

describe("行列与外观", () => {
  test("改行列后画面按格子数变大", async () => {
    mounted = await mountForTest({ cols: 20, rows: 5 });
    const { host, view } = mounted;
    const before = canvasSize(host);
    view.resize(30, 8);
    await nextFrame();
    const after = canvasSize(host);
    expect(view.cols).toBe(30);
    expect(view.rows).toBe(8);
    expect(after.width / before.width).toBeCloseTo(30 / 20, 1);
    expect(after.height / before.height).toBeCloseTo(8 / 5, 1);
  });

  test("调大字号后格子和画面随之变大", async () => {
    mounted = await mountForTest({ appearance: { fontFamily: "monospace", fontSize: 12 } });
    const { host, view } = mounted;
    const cell = view.cellSize;
    const before = canvasSize(host);
    view.setAppearance({ fontSize: 24 });
    await nextFrame();
    const grown = view.cellSize;
    expect(grown.width / cell.width).toBeGreaterThan(1.6);
    expect(grown.width / cell.width).toBeLessThan(2.4);
    expect(grown.height / cell.height).toBeGreaterThan(1.6);
    expect(canvasSize(host).width / before.width).toBeCloseTo(grown.width / cell.width, 1);
  });

  test("换字体族后格子尺寸按新字体量", async () => {
    mounted = await mountForTest({ appearance: { fontFamily: "monospace", fontSize: 16 } });
    const { view } = mounted;
    const mono = view.cellSize.width;
    // serif is proportional, so "M" is wider than in monospace; cell width is measured by "M".
    view.setAppearance({ fontFamily: "serif" });
    expect(view.cellSize.width).not.toBe(mono);
  });

  test("外观里的坏值被拒绝，视图保持原样", async () => {
    mounted = await mountForTest();
    const { view } = mounted;
    const cell = view.cellSize;
    expect(() => view.setAppearance({ theme: { background: "red" } })).toThrow(
      InvalidTerminalAppearance,
    );
    expect(() => view.setAppearance({ fontSize: Number.NaN })).toThrow(InvalidTerminalAppearance);
    expect(() => view.setAppearance({ fontSize: 0 })).toThrow(InvalidTerminalAppearance);
    expect(() => view.resize(0, 5)).toThrow(RangeError);
    expect(view.cellSize).toEqual(cell);
  });
});

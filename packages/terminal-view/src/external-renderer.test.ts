import { afterEach, describe, expect, test } from "vitest";

import { FakeScreenModel } from "./testing/fake-screen-model.ts";
import { mountForTest, nextFrame, RecordingRenderer } from "./testing/fixture.ts";
import type { Mounted } from "./testing/fixture.ts";
import { compose, resetSyntheticIme } from "./testing/ime.ts";
import { mouseAt } from "./testing/pointer.ts";

// External renderer (SIGO-182, ADR-0018): the view hands a grid-sized container to the renderer without drawing itself,
// pushing appearance only when appearance, size, or focus changes. Expected values come from the test theme and mountForTest literals, not derived from view code.

let mounted: Mounted | undefined;
afterEach(() => {
  mounted?.cleanup();
  mounted = undefined;
  resetSyntheticIme();
});

async function mountWithRenderer(model = new FakeScreenModel()) {
  const renderer = new RecordingRenderer();
  mounted = await mountForTest({ model, renderer });
  return { renderer, mounted, model };
}

/** External renderer container (pointer coordinates convert relative to it, matching the normal canvas position). */
function screenOf(renderer: RecordingRenderer): HTMLElement {
  if (!renderer.container) throw new Error("渲染器没有拿到容器");
  return renderer.container;
}

describe("外部渲染器", () => {
  test("把视图里的容器交给渲染器，按网格铺尺寸，视图自己不放画布", async () => {
    const { renderer, mounted: view } = await mountWithRenderer();
    expect(renderer.container).toBeDefined();
    expect(view.host.contains(renderer.container ?? null)).toBe(true);
    // The canvas is created inside the container by the renderer; the view's own 2D canvas is not mounted.
    expect(view.host.querySelector("canvas")).toBeNull();
    const { width, height } = view.view.cellSize;
    expect(renderer.container?.style.width).toBe(`${20 * width}px`);
    expect(renderer.container?.style.height).toBe(`${5 * height}px`);
  });

  test("推给渲染器的外观：网格、格子度量、主题色、光标样式与焦点", async () => {
    const { renderer, mounted: view } = await mountWithRenderer();
    const look = renderer.last;
    expect(look).toMatchObject({
      cols: 20,
      rows: 5,
      cellWidth: view.view.cellSize.width,
      cellHeight: view.view.cellSize.height,
      dpr: window.devicePixelRatio,
      fontFamily: "monospace",
      fontSize: 16,
      foreground: 0xf0f0f0,
      background: 0x101010,
      cursor: 0xf0f0f0,
      cursorStyle: "block",
      focused: false,
    });
    expect(look?.palette[1]).toBe(0xff0000);
    expect(look?.baseline).toBeGreaterThan(0);
    expect(look?.baseline).toBeLessThan(view.view.cellSize.height);
  });

  test("聚焦、改尺寸、换卡片表面、换光标样式都重推外观", async () => {
    const { renderer, mounted: view } = await mountWithRenderer();
    view.view.focus();
    await nextFrame();
    expect(renderer.last?.focused).toBe(true);
    view.view.resize(30, 8);
    expect(renderer.last).toMatchObject({ cols: 30, rows: 8 });
    expect(renderer.container?.style.width).toBe(`${30 * view.view.cellSize.width}px`);
    view.view.setSurface("#223344");
    expect(renderer.last?.background).toBe(0x223344);
    view.view.setAppearance({ cursorStyle: "bar" });
    expect(renderer.last?.cursorStyle).toBe("bar");
  });

  test("格子度量由视图自己量：换字号后按比例变大，推给渲染器的外观跟着变", async () => {
    const { renderer, mounted: view } = await mountWithRenderer();
    const normal = view.view.cellSize;
    view.view.setAppearance({ fontSize: 24 });
    const larger = view.view.cellSize;
    // 16px -> 24px: monospace cell width and height scale by ~1.5x (rounded to pixels, with tolerance).
    expect(larger.width / normal.width).toBeGreaterThan(1.3);
    expect(larger.width / normal.width).toBeLessThan(1.7);
    expect(larger.height / normal.height).toBeGreaterThan(1.3);
    expect(renderer.last).toMatchObject({ cellWidth: larger.width, cellHeight: larger.height });
  });

  test("外观带上光标闪烁与选区色（主题没给时取 CanvasRenderer 的默认值）", async () => {
    const { renderer, mounted: view } = await mountWithRenderer();
    expect(renderer.last).toMatchObject({
      cursorBlink: false,
      selectionBackground: 0xd4d4d4,
      selectionForeground: 0x1e1e1e,
    });
    view.view.setAppearance({
      cursorBlink: true,
      theme: {
        background: "#101010",
        selectionBackground: "#335577",
        selectionForeground: "#ffeedd",
      },
    });
    expect(renderer.last).toMatchObject({
      cursorBlink: true,
      selectionBackground: 0x335577,
      selectionForeground: 0xffeedd,
    });
  });
});

// Interactive overlay (SIGO-185): selection, link, scrollbar, preedit, and scrollback state still belong to the view (pointer/input layers), while drawing goes to the external
// renderer; the view pushes the whole overlay after every change. Expected values come from cell coordinates of actions and test literals.
describe("外部渲染器的交互图层", () => {
  test("新一帧移动光标后，refresh 当场把输入框挪到新光标格（不等下一帧）", async () => {
    const { model, mounted: view } = await mountWithRenderer();
    view.view.focus();
    model.cursor = { x: 7, y: 2, visible: true };
    view.view.refresh();
    const textarea = view.host.querySelector("textarea");
    const screen = view.host.querySelector("[data-terminal-view] > div");
    if (!textarea || !screen) throw new Error("缺输入框或画面容器");
    const { width, height } = view.view.cellSize;
    const left = textarea.getBoundingClientRect().left - screen.getBoundingClientRect().left;
    const top = textarea.getBoundingClientRect().top - screen.getBoundingClientRect().top;
    expect(Math.round(left)).toBe(Math.round(7 * width));
    expect(Math.round(top)).toBe(Math.round(2 * height));
  });

  test("拖选的选区以视口坐标推给渲染器，单击清除后推空", async () => {
    const { renderer, mounted: view } = await mountWithRenderer();
    const screen = screenOf(renderer);
    const at = (col: number, row: number) => {
      const rect = screen.getBoundingClientRect();
      const { width, height } = view.view.cellSize;
      return { x: rect.left + (col + 0.5) * width, y: rect.top + (row + 0.5) * height };
    };
    mouseAt(screen, "mousedown", at(2, 1));
    mouseAt(document, "mousemove", at(5, 3), { buttons: 1 });
    mouseAt(document, "mouseup", at(5, 3));
    await nextFrame();
    expect(renderer.layer?.selection).toEqual({
      startRow: 1,
      startCol: 2,
      endRow: 3,
      endCol: 5,
      rectangle: false,
    });
    mouseAt(screen, "mousedown", at(0, 0));
    mouseAt(document, "mouseup", at(0, 0));
    await nextFrame();
    expect(renderer.layer?.selection).toBeNull();
  });

  test("回看历史时推可见的历史行（已解析颜色）与滚动条；回到底部后历史为空", async () => {
    const model = new FakeScreenModel();
    model.history = 10;
    const { renderer, mounted: view } = await mountWithRenderer(model);
    view.view.scrollTo(3);
    await nextFrame();
    const layer = renderer.layer;
    // Top 3 rows of viewport are scrollback, 3 words per cell; history rows come from fake row 0 ("R", red).
    expect(layer?.history?.rows).toBe(3);
    expect(layer?.history?.cols).toBe(20);
    expect(layer?.history?.cells.length).toBe(3 * 20 * 3);
    expect(layer?.history?.cells[0]).toBe(0xff0000);
    // First cell: no flags, width 1, 1 code point.
    expect(layer?.history?.cells[2]).toBe((1 << 8) | (1 << 16));
    expect(layer?.history?.text).toBe("RRR");
    expect(layer?.scrollbar).toMatchObject({ opacity: 1, scrolled: true });
    view.view.scrollTo(0);
    await nextFrame();
    expect(renderer.layer?.history).toBeNull();
  });

  test("组合中把预编辑串按格排在光标处推给渲染器，宽字符占 2 格，确认后清空", async () => {
    const model = new FakeScreenModel();
    model.cursor = { x: 3, y: 1, visible: true };
    const { renderer, mounted: view } = await mountWithRenderer(model);
    view.view.focus();
    await compose("中a");
    await nextFrame();
    // Each grapheme [col, row, width | selected << 8 | count << 16]: wide CJK char occupies 2 cells from (3, 1), "a" is at (5, 1).
    expect(Array.from(renderer.layer?.preedit?.cells ?? [])).toEqual([
      3,
      1,
      2 | (1 << 16),
      5,
      1,
      1 | (1 << 16),
    ]);
    expect(renderer.layer?.preedit?.text).toBe("中a");
    // No DOM preedit overlay cells remain in the view (drawn by the renderer).
    expect(view.host.querySelectorAll("[aria-hidden] span")).toHaveLength(0);
  });

  test("预测回显（SIGO-191）随图层推给渲染器：按格编码、带预测光标；回看中不推，撤空后为 null", async () => {
    const model = new FakeScreenModel();
    model.history = 10;
    const { renderer, mounted: view } = await mountWithRenderer(model);
    view.view.setPrediction({
      cells: [
        { col: 4, row: 2, text: "l" },
        { col: 5, row: 2, text: "s" },
      ],
      cursor: { col: 6, row: 2 },
    });
    // Each char [col, row, width | count << 16], same encoding as preedit.
    expect(Array.from(renderer.layer?.prediction?.cells ?? [])).toEqual([
      4,
      2,
      1 | (1 << 16),
      5,
      2,
      1 | (1 << 16),
    ]);
    expect(renderer.layer?.prediction?.text).toBe("ls");
    expect(renderer.layer?.prediction?.cursor).toEqual({ col: 6, row: 2 });
    view.view.scrollTo(3);
    await nextFrame();
    expect(renderer.layer?.prediction).toBeNull();
    view.view.scrollTo(0);
    await nextFrame();
    expect(renderer.layer?.prediction?.text).toBe("ls");
    view.view.setPrediction(null);
    expect(renderer.layer?.prediction).toBeNull();
  });
});

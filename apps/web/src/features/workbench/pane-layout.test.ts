// @vitest-environment node

import type { LayoutNode } from "@sigo/layout/contract";
import { describe, expect, it } from "vitest";

import { dividerMinimums, layoutTab, paneGridFor } from "./pane-layout.ts";

const block = (id: string, weight?: number): LayoutNode => ({
  id,
  type: "block",
  ...(weight !== undefined && { size: { weight } }),
});
const row = (id: string, children: LayoutNode[], weight?: number): LayoutNode => ({
  id,
  type: "row",
  children,
  ...(weight !== undefined && { size: { weight } }),
});
const column = (id: string, children: LayoutNode[]): LayoutNode => ({
  id,
  type: "column",
  children,
});

describe("布局引擎：按布局树算窗格卡片与分隔线的几何（与原 flex 布局同义）", () => {
  it("单窗格四周留 gap，铺满其余空间", () => {
    const geometry = layoutTab({ root: block("a") }, { width: 800, height: 600, gap: 6, dpr: 1 });
    expect(geometry.panes.get("a")).toEqual({ x: 6, y: 6, width: 788, height: 588 });
    expect(geometry.dividers).toEqual([]);
  });

  it("左右分屏按权重分去掉分隔线后的空间，分隔线占 gap 那么宽", () => {
    const geometry = layoutTab(
      { root: row("r", [block("a", 1), block("b", 3)]) },
      { width: 412, height: 300, gap: 6, dpr: 2 },
    );
    // Content area width 400, divider 6, remaining 394: 1/4 = 98.5, 3/4 = 295.5.
    expect(geometry.panes.get("a")).toEqual({ x: 6, y: 6, width: 98.5, height: 288 });
    expect(geometry.panes.get("b")).toEqual({ x: 110.5, y: 6, width: 295.5, height: 288 });
    expect(geometry.dividers).toEqual([
      {
        splitId: "r",
        index: 0,
        vertical: false,
        rect: { x: 104.5, y: 6, width: 6, height: 288 },
        before: 98.5,
        after: 295.5,
      },
    ]);
  });

  it("边按设备像素取整：2x 下落在半像素，1x 下落到整像素，两侧窗格不留缝也不重叠", () => {
    const tree = { root: row("r", [block("a"), block("b"), block("c")]) };
    const half = layoutTab(tree, { width: 100, height: 50, gap: 4, dpr: 2 });
    const whole = layoutTab(tree, { width: 100, height: 50, gap: 4, dpr: 1 });
    for (const geometry of [half, whole]) {
      const a = geometry.panes.get("a");
      const b = geometry.panes.get("b");
      const first = geometry.dividers[0];
      if (!a || !b || !first) throw new Error("缺几何");
      expect(a.x + a.width).toBe(first.rect.x);
      expect(first.rect.x + first.rect.width).toBe(b.x);
    }
    // (92 - 8) / 3 = 28 -> first right edge 4 + 28 = 32 (exact); second runs from 36 to 64.
    expect(whole.panes.get("b")).toEqual({ x: 36, y: 4, width: 28, height: 42 });
    const odd = layoutTab(tree, { width: 101, height: 50, gap: 4, dpr: 2 });
    // (93 - 8) / 3 = 28.333... -> right edge 32.333... snaps to 32.5 (device pixel grid at 2x).
    expect(odd.panes.get("a")?.width).toBe(28.5);
  });

  it("嵌套：上下分屏里再左右分", () => {
    const geometry = layoutTab(
      { root: column("c", [block("top"), row("r", [block("l"), block("rr")])]) },
      { width: 212, height: 212, gap: 6, dpr: 1 },
    );
    expect(geometry.panes.get("top")).toEqual({ x: 6, y: 6, width: 200, height: 97 });
    expect(geometry.panes.get("l")).toEqual({ x: 6, y: 109, width: 97, height: 97 });
    expect(geometry.panes.get("rr")).toEqual({ x: 109, y: 109, width: 97, height: 97 });
    expect(geometry.dividers.map(({ splitId, vertical }) => [splitId, vertical])).toEqual([
      ["c", true],
      ["r", false],
    ]);
  });

  it("窄屏时左右分屏改为上下排（同 max-width: 680px 的样式）", () => {
    const geometry = layoutTab(
      { root: row("r", [block("a"), block("b")]) },
      { width: 312, height: 412, gap: 6, dpr: 1, stackRows: true },
    );
    expect(geometry.panes.get("a")).toEqual({ x: 6, y: 6, width: 300, height: 197 });
    expect(geometry.dividers[0]?.vertical).toBe(true);
  });

  it("narrow screen: stacked panes keep their floor and the layout grows past the area instead of overlapping", () => {
    const root = row("r", [column("c", [block("a", 2), block("b")]), block("d"), block("e")]);
    const floors: Record<string, number> = { a: 96, b: 96, d: 96, e: 130 };
    const geometry = layoutTab(
      { root },
      {
        width: 360,
        height: 300,
        gap: 6,
        dpr: 1,
        stackRows: true,
        paneFloor: (pane) => floors[pane] ?? 0,
      },
    );
    // Floors 96 + 96 + 96 + 130 plus three 6px dividers = 436 inside, 448 with the outer gaps.
    expect(geometry.minHeight).toBe(448);
    expect(geometry.panes.get("a")).toEqual({ x: 6, y: 6, width: 348, height: 96 });
    expect(geometry.panes.get("b")).toEqual({ x: 6, y: 108, width: 348, height: 96 });
    expect(geometry.panes.get("d")).toEqual({ x: 6, y: 210, width: 348, height: 96 });
    expect(geometry.panes.get("e")).toEqual({ x: 6, y: 312, width: 348, height: 130 });
    const boxes = [...geometry.panes.values()].toSorted((first, second) => first.y - second.y);
    boxes.slice(1).forEach((box, index) => {
      const above = boxes[index]!;
      expect(box.y).toBeGreaterThanOrEqual(above.y + above.height);
    });
  });

  it("narrow screen with room to spare: weights share the area, and a pane below its floor keeps the floor", () => {
    const geometry = layoutTab(
      { root: row("r", [block("a", 1), block("b", 9)]) },
      { width: 312, height: 412, gap: 6, dpr: 1, stackRows: true, paneFloor: () => 96 },
    );
    // 394 to share: a's weighted 39.4 is under its floor, so it keeps 96 and b takes the remaining 298.
    expect(geometry.panes.get("a")).toEqual({ x: 6, y: 6, width: 300, height: 96 });
    expect(geometry.panes.get("b")).toEqual({ x: 6, y: 108, width: 300, height: 298 });
    expect(geometry.minHeight).toBe(210);
    // Wide layouts ignore floors and report no minimum height.
    const wide = layoutTab(
      { root: row("r", [block("a", 1), block("b", 9)]) },
      { width: 312, height: 412, gap: 6, dpr: 1, paneFloor: () => 96 },
    );
    expect(wide.minHeight).toBe(0);
    expect(wide.panes.get("a")?.width).toBeCloseTo(29.4, 0);
  });

  it("放大一个窗格时只有它，铺满；其余窗格与分隔线不出现", () => {
    const geometry = layoutTab(
      { root: row("r", [block("a"), block("b")]), expanded: "b" },
      { width: 412, height: 300, gap: 6, dpr: 1 },
    );
    expect([...geometry.panes.keys()]).toEqual(["b"]);
    expect(geometry.panes.get("b")).toEqual({ x: 6, y: 6, width: 400, height: 288 });
    expect(geometry.dividers).toEqual([]);
  });

  it("拖动草稿覆盖这一组的权重；布局里的权重变了（写回后）草稿失效", () => {
    const root = row("r", [block("a"), block("b")]);
    const area = { width: 412, height: 300, gap: 6, dpr: 2 };
    const drafted = layoutTab({ root, drafts: new Map([["r", draft(root, [1, 3])]]) }, area);
    expect(drafted.panes.get("a")?.width).toBe(98.5);
    const stored = row("r", [block("a", 2), block("b", 2)]);
    const stale = layoutTab({ root: stored, drafts: new Map([["r", draft(root, [1, 3])]]) }, area);
    expect(stale.panes.get("a")?.width).toBe(197);
  });

  it("面积放不下时窗格尺寸不为负", () => {
    const geometry = layoutTab(
      { root: row("r", [block("a"), block("b")]) },
      { width: 10, height: 10, gap: 6, dpr: 1 },
    );
    for (const rect of geometry.panes.values()) {
      expect(rect.width).toBeGreaterThanOrEqual(0);
      expect(rect.height).toBeGreaterThanOrEqual(0);
    }
  });
});

describe("分隔线两侧的下限：按引擎几何与每个窗格的下限算，不读 DOM 嵌套（SIGO-339）", () => {
  const floors: Record<string, number> = { a: 120, b: 120, c: 30 };
  const floor = (pane: string) => floors[pane] ?? 0;

  it("两侧都是窗格：各取窗格自己的下限，窗格下限按主轴尺寸给", () => {
    const root = row("r", [block("a"), block("b")]);
    const geometry = layoutTab({ root }, { width: 412, height: 300, gap: 6, dpr: 1 });
    const sizes: [string, number][] = [];
    const result = dividerMinimums(
      root,
      { splitId: "r", index: 0 },
      geometry,
      { vertical: false },
      (pane, size) => {
        sizes.push([pane, size]);
        return pane === "a" ? 120 : 150;
      },
    );
    expect(result).toEqual({ minBefore: 120, minAfter: 150 });
    // Content width is 400 with a 6px divider, leaving 197px on each side.
    expect(sizes).toEqual([
      ["a", 197],
      ["b", 197],
    ]);
  });

  it("同向嵌套：子树按自己的权重分，保住最先触到下限的那个窗格", () => {
    const root = row("r", [block("a"), row("s", [block("b"), block("c")])]);
    const geometry = layoutTab({ root }, { width: 412, height: 300, gap: 6, dpr: 2 });
    // Right subtree is 197px wide; minus the 6px inner divider leaves 191px (95.5px each for b and c); b needs 120px, so the group scales to 191 * 120 / 95.5 = 240, plus the 6px divider = 246.
    expect(
      dividerMinimums(root, { splitId: "r", index: 0 }, geometry, { vertical: false }, floor),
    ).toEqual({ minBefore: 120, minAfter: 246 });
  });

  it("异向嵌套：子树取各窗格下限的最大值", () => {
    const root = row("r", [block("a"), column("s", [block("b"), block("c")])]);
    const geometry = layoutTab({ root }, { width: 412, height: 300, gap: 6, dpr: 1 });
    expect(
      dividerMinimums(root, { splitId: "r", index: 0 }, geometry, { vertical: false }, floor),
    ).toEqual({ minBefore: 120, minAfter: 120 });
  });

  it("窄屏下 row 竖排：按高度算，内层 row 与主轴同向", () => {
    const root = row("r", [block("a"), row("s", [block("b"), block("c")])]);
    const geometry = layoutTab(
      { root },
      { width: 400, height: 412, gap: 6, dpr: 2, stackRows: true },
    );
    expect(
      dividerMinimums(
        root,
        { splitId: "r", index: 0 },
        geometry,
        { vertical: true, stackRows: true },
        floor,
      ),
    ).toEqual({ minBefore: 120, minAfter: 246 });
  });

  it("拆分或分隔线不在布局里时没有读数", () => {
    const root = row("r", [block("a"), block("b")]);
    const geometry = layoutTab({ root }, { width: 412, height: 300, gap: 6, dpr: 1 });
    expect(
      dividerMinimums(root, { splitId: "r", index: 1 }, geometry, { vertical: false }, floor),
    ).toBeUndefined();
    expect(
      dividerMinimums(root, { splitId: "x", index: 0 }, geometry, { vertical: false }, floor),
    ).toBeUndefined();
  });
});

describe("窗格行列：视口内尺寸扣掉四周 8px 留白后按格子算（同 preferredGrid）", () => {
  it("向下取整，至少 2 列 2 行", () => {
    expect(paneGridFor({ width: 816, height: 416 }, { width: 8, height: 16 })).toEqual({
      cols: 100,
      rows: 25,
    });
    expect(paneGridFor({ width: 823, height: 431 }, { width: 8, height: 16 })).toEqual({
      cols: 100,
      rows: 25,
    });
    expect(paneGridFor({ width: 10, height: 10 }, { width: 8, height: 16 })).toEqual({
      cols: 2,
      rows: 2,
    });
  });
});

function draft(root: LayoutNode, weights: number[]) {
  return { base: root.children?.map((child) => child.size?.weight ?? 1) ?? [], weights };
}

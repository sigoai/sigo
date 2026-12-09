// @vitest-environment node

import { describe, expect, it } from "vitest";

import { dragWeights, MIN_PANE_PIXELS, pairPercent } from "./split-weights.ts";

describe("dragWeights", () => {
  it("等比例归一整组极限权重，仍可将相邻两格从一半调整到 55%", () => {
    const weights = dragWeights(
      { index: 0, weights: [1_000_000, 1_000_000, 500_000], before: 300, after: 300 },
      30,
    );
    expect(weights).toEqual([
      1_000_000,
      expect.closeTo(818_181.8182, 4),
      expect.closeTo(454_545.4545, 3),
    ]);
    expect(weights.every((weight) => weight > 0 && weight <= 1_000_000)).toBe(true);
  });

  it.each([1_000_000, 2_000_000])("相邻权重为 %d 时保留合法的最小正权重", (weight) => {
    const weights = dragWeights(
      { index: 0, weights: [weight, weight, 5e-324], before: 300, after: 300 },
      30,
    );
    expect(weights).toEqual([1_000_000, expect.closeTo(818_181.8182, 4), 5e-324]);
  });

  it("只改分隔线两侧那一对，两者权重之和不变", () => {
    // Three Panes at 1:1:2 with 300px on each side of the first divider, dragged 150px right: first two become 450:150.
    const weights = dragWeights({ index: 0, weights: [1, 1, 2], before: 300, after: 300 }, 150);
    expect(weights).toEqual([1.5, 0.5, 2]);
  });

  it("两侧至少留最小宽度", () => {
    const start = { index: 0, weights: [1, 1], before: 400, after: 400 };
    expect(dragWeights(start, 10_000)).toEqual([1.76, 0.24]);
    expect(dragWeights(start, -10_000)).toEqual([0.24, 1.76]);
    expect(MIN_PANE_PIXELS).toBe(96);
  });

  it("按分隔线两侧各自的字格和工具栏限制拖动", () => {
    const start = {
      index: 0,
      weights: [1, 1],
      before: 400,
      after: 400,
      minBefore: 180,
      minAfter: 140,
    };
    expect(dragWeights(start, -1000)).toEqual([0.45, 1.55]);
    expect(dragWeights(start, 1000)).toEqual([1.65, 0.35]);
  });

  it("权重保留四位小数", () => {
    expect(dragWeights({ index: 1, weights: [1, 1, 1], before: 300, after: 300 }, 100)).toEqual([
      1, 1.3333, 0.6667,
    ]);
  });

  it("没有尺寸时保持原样", () => {
    expect(dragWeights({ index: 0, weights: [2, 1], before: 0, after: 0 }, 50)).toEqual([2, 1]);
  });
});

it("pairPercent 给出左侧所占百分比", () => {
  expect(pairPercent([3, 1], 0)).toBe(75);
  expect(pairPercent([1, 1, 2], 1)).toBe(33);
});

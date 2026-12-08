import { describe, expect, it } from "vitest";

import { isPageMounted, pageHeightAtPosition, pagerBoxHeight } from "./tabPagerMath.ts";

describe("pageHeightAtPosition", () => {
  it("整数位 = 该页实测高；中途线性插值", () => {
    expect(pageHeightAtPosition([300, 500], 0)).toBe(300);
    expect(pageHeightAtPosition([300, 500], 1)).toBe(500);
    expect(pageHeightAtPosition([300, 500], 0.5)).toBe(400);
  });

  it("越界钳到端页；未量到的页退回另一页；全未量到给 1pt", () => {
    expect(pageHeightAtPosition([300, 500], -0.3)).toBe(300);
    expect(pageHeightAtPosition([300, 500], 1.6)).toBe(500);
    expect(pageHeightAtPosition([300, 0], 0.5)).toBe(300);
    expect(pageHeightAtPosition([0, 500], 0.5)).toBe(500);
    expect(pageHeightAtPosition([0, 0], 0.5)).toBe(1);
    expect(pageHeightAtPosition([], 0)).toBe(1);
  });
});

describe("pagerBoxHeight", () => {
  it("取最高页；未量到的 0 不参与；一页都没有给 1pt", () => {
    expect(pagerBoxHeight([300, 500])).toBe(500);
    expect(pagerBoxHeight([0, 500, 0])).toBe(500);
    expect(pagerBoxHeight([])).toBe(1);
  });
});

describe("isPageMounted", () => {
  it("只挂选中页 ± 1", () => {
    expect(isPageMounted(1, 1)).toBe(true);
    expect(isPageMounted(2, 1)).toBe(true);
    expect(isPageMounted(3, 1)).toBe(false);
  });
});

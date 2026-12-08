import { createHash } from "node:crypto";

import { describe, expect, it } from "vitest";

import { dotsPath, mainMarkDots, markCoverage, nebulaColor, smallMarkDots } from "./mark.ts";

const reach = (dot: { x: number; y: number; r: number }) =>
  Math.hypot(dot.x - 12, dot.y - 12) + dot.r;

describe("主版网点", () => {
  it("定稿参数下有 97 个点", () => {
    expect(mainMarkDots()).toHaveLength(97);
  });

  it("所有点都落在半径 10.5 的圆内", () => {
    for (const dot of mainMarkDots()) expect(reach(dot)).toBeLessThanOrEqual(10.5);
  });
});

describe("小尺寸版网点", () => {
  it("21 个 S 点加 20 个外环点", () => {
    const dots = smallMarkDots();
    expect(dots).toHaveLength(41);
    expect(dots.filter((dot) => dot.r === 1.05)).toHaveLength(21);
    expect(dots.filter((dot) => dot.r === 0.75)).toHaveLength(20);
  });

  it("外环点圆心在半径 10.5 上，整个标不出 24 单位画布", () => {
    const dots = smallMarkDots();
    for (const dot of dots.filter((item) => item.r === 0.75)) {
      expect(Math.hypot(dot.x - 12, dot.y - 12)).toBeCloseTo(10.5, 9);
    }
    for (const dot of dots) expect(reach(dot)).toBeLessThanOrEqual(12);
  });
});

describe("路径与配色", () => {
  it("网点路径与定稿画板逐字一致", () => {
    const sha = (text: string) => createHash("sha256").update(text).digest("hex");
    expect(dotsPath(mainMarkDots().slice(0, 1))).toBe(
      "M3.60 8.67 a0.07 0.07 0 1 0 0.14 0 a0.07 0.07 0 1 0 -0.14 0 Z",
    );
    // Expected values are the sha256 digests of the main / small paths in the finalized board BrandHalftone.dc.html script.
    expect(sha(dotsPath(mainMarkDots()))).toBe(
      "41f05cc5be622feababa7e1f2dbf7e9461fb7b2a82e37467b73956ccc81c051b",
    );
    expect(sha(dotsPath(smallMarkDots()))).toBe(
      "be013215f43e7e9d515d90db375e989ed0ae51bb34f3940fe79bd464de67b97d",
    );
  });

  it("星云色按方位取色，深底向白提亮、浅底向墨色压暗", () => {
    const [first] = mainMarkDots();
    expect(nebulaColor(first, "dark")).toBe("#4f82ef");
    expect(nebulaColor(first, "light")).toBe("#4b7fed");
  });
});

describe("markCoverage", () => {
  it("外环点中心不透明，画布角落透明", () => {
    // In a 64px canvas, 1 unit = 8/3 px; the 0-deg outer ring dot center (22.5, 12) units = (60, 32) px with radius 2 px.
    const alpha = markCoverage(smallMarkDots(), 64);
    expect(alpha).toHaveLength(64 * 64);
    const pixel = (x: number, y: number) => alpha[y * 64 + x];
    expect(pixel(59, 31)).toBe(255);
    expect(pixel(0, 0)).toBe(0);
    expect(pixel(63, 63)).toBe(0);
  });
});

import { describe, expect, test } from "vitest";

import { cornerRadius, ellipsize, fitViewBox } from "./canvas-chrome.ts";

// Title bar painting on the single canvas (SIGO-303): pure helpers that mirror what CSS does for the DOM title bar
// (text-overflow ellipsis, border-radius clamping, SVG viewBox meet). Pixel placement is covered by single-canvas.spec.ts.

/** Monospace stand-in: every grapheme and the ellipsis are 10px wide. */
const measure = (value: string) => [...new Intl.Segmenter().segment(value)].length * 10;

describe("ellipsize", () => {
  test("放得下就原样返回", () => {
    expect(ellipsize("claude", 60, measure)).toBe("claude");
  });

  test("放不下时取能连同省略号放下的最长前缀，去掉末尾空格", () => {
    expect(ellipsize("claude code", 60, measure)).toBe("claud…");
    expect(ellipsize("ab cdef", 40, measure)).toBe("ab…");
  });

  test("按字素切，不拆 emoji 与组合字符；一个字都放不下时为空", () => {
    expect(ellipsize("👩‍💻👩‍💻👩‍💻", 25, measure)).toBe("👩‍💻…");
    expect(ellipsize("abc", 5, measure)).toBe("");
  });
});

describe("cornerRadius", () => {
  test("px 原值，百分比按短边，胶囊夹到短边一半", () => {
    expect(cornerRadius("4px", 16, 16)).toBe(4);
    expect(cornerRadius("50%", 8, 8)).toBe(4);
    expect(cornerRadius("9999px", 40, 24)).toBe(12);
    expect(cornerRadius("0px", 10, 10)).toBe(0);
  });
});

describe("fitViewBox", () => {
  test("viewBox 等比放进盒子并居中（xMidYMid meet）", () => {
    expect(fitViewBox({ x: 0, y: 0, width: 16, height: 16 }, { width: 14, height: 14 })).toEqual({
      scale: 14 / 16,
      dx: 0,
      dy: 0,
    });
    expect(fitViewBox({ x: 0, y: 0, width: 24, height: 24 }, { width: 16, height: 18 })).toEqual({
      scale: 16 / 24,
      dx: 0,
      dy: 1,
    });
    expect(fitViewBox({ x: 2, y: 2, width: 10, height: 10 }, { width: 20, height: 20 })).toEqual({
      scale: 2,
      dx: -4,
      dy: -4,
    });
  });
});

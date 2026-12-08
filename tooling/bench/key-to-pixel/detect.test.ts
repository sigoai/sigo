import { describe, expect, it } from "vitest";

import { detectGlyph } from "./detect.ts";

const MS = 1_000_000;
const options = { minChangedPixels: 20, timeoutMs: 500 };

describe("detectGlyph", () => {
  it("取按键后第一帧达到阈值的画面变化作为字符出现时刻", () => {
    const sample = {
      keyDownAt: 1_000 * MS,
      frames: [
        { at: 1_008 * MS, changedPixels: 0 },
        { at: 1_016 * MS, changedPixels: 140 },
        { at: 1_024 * MS, changedPixels: 140 },
      ],
    };
    expect(detectGlyph(sample, options)).toEqual({ kind: "hit", latencyMs: 16 });
  });

  it("按键前基线已在变化（光标闪烁、别的输出）时判为不稳定，样本作废", () => {
    const sample = {
      keyDownAt: 1_000 * MS,
      frames: [
        { at: 996 * MS, changedPixels: 60 },
        { at: 1_016 * MS, changedPixels: 140 },
      ],
    };
    expect(detectGlyph(sample, options)).toEqual({ kind: "unstable" });
  });

  it("超时窗口内没有达到阈值的变化时判为未命中", () => {
    const sample = {
      keyDownAt: 1_000 * MS,
      frames: [
        { at: 1_100 * MS, changedPixels: 5 },
        { at: 1_600 * MS, changedPixels: 140 },
      ],
    };
    expect(detectGlyph(sample, options)).toEqual({ kind: "miss" });
  });
});

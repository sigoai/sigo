import { describe, expect, test } from "vitest";

import { chooseLocalFonts, readLocalFonts, styleBits } from "./local-fonts.ts";
import type { LocalFontCandidate } from "./local-fonts.ts";

function font(family: string, style: string): LocalFontCandidate {
  return {
    family,
    style,
    postscriptName: `${family}-${style}`.replaceAll(" ", ""),
    blob: () => Promise.resolve(new Blob([new Uint8Array(4)])),
  };
}

const INSTALLED = [
  font("SF Mono", "Light"),
  font("SF Mono", "Regular"),
  font("SF Mono", "Bold"),
  font("SF Mono", "Regular Italic"),
  font("SF Mono", "Bold Italic"),
  font("SF Mono", "Heavy"),
  font("Menlo", "Regular"),
  font("Hack Nerd Font", "Regular"),
  font("Symbols Nerd Font Mono", "Regular"),
  font("PingFang SC", "Regular"),
];

describe("本机字体挑选", () => {
  test("样式名换成粗 / 斜位，细体和中间字重不用", () => {
    expect(styleBits("Regular")).toBe(0);
    expect(styleBits("Bold")).toBe(1);
    expect(styleBits("Italic")).toBe(2);
    expect(styleBits("Bold Oblique")).toBe(3);
    expect(styleBits("Light")).toBeUndefined();
    expect(styleBits("SemiBold Italic")).toBeUndefined();
  });

  test("读用户选的字体的四个样式，加一套 Nerd Font 图标回退；中日韩大字体不读", () => {
    const chosen = chooseLocalFonts(INSTALLED, '"SF Mono", "JetBrains Mono", monospace');
    expect(chosen.map(({ font: item, family, style }) => [item.style, family, style])).toEqual([
      ["Regular", "sf mono", 0],
      ["Bold", "sf mono", 1],
      ["Regular Italic", "sf mono", 2],
      ["Bold Italic", "sf mono", 3],
      ["Regular", "symbols nerd font mono", 0],
    ]);
  });

  test("用随包字体时只读 Nerd Font 回退", () => {
    const chosen = chooseLocalFonts(
      INSTALLED,
      '"JetBrains Mono", "JetBrains Mono Variable", monospace',
    );
    expect(chosen.map(({ family }) => family)).toEqual(["symbols nerd font mono"]);
  });

  test("没有 Symbols Nerd Font Mono 时取任一 Nerd Font 的常规体", () => {
    const chosen = chooseLocalFonts(
      INSTALLED.filter((item) => item.family !== "Symbols Nerd Font Mono"),
      "monospace",
    );
    expect(chosen.map(({ family }) => family)).toEqual(["hack nerd font"]);
  });

  test("没授权「本地字体」时什么都不读，也不弹授权框", async () => {
    // In the test browser this permission is not granted (WebKit lacks queryLocalFonts): returns empty so the renderer uses built-in fonts.
    await expect(readLocalFonts('"SF Mono", monospace')).resolves.toEqual([]);
  });
});

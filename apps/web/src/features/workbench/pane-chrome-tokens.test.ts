import { describe, expect, test } from "vitest";

import { documentScheme, paneChromeTokens } from "./pane-chrome-tokens.ts";

describe("pane title bar tokens (SIGO-529)", () => {
  test("match the PaneCard header geometry from the board", () => {
    expect(paneChromeTokens("dark").metrics).toEqual({
      headerHeight: 32,
      rule: 1,
      padStart: 14,
      padEnd: 8,
      gap: 8,
      trailingGap: 6,
      icon: 16,
      statusBox: 16,
      dot: 6,
      exitedIcon: 12,
      offlineDot: 8,
      menuBox: 24,
      menuIcon: 14,
      radius: 16,
      dividerLine: 2,
      dragDim: 0.55,
    });
    expect(paneChromeTokens("light").fonts.title).toEqual({
      size: 13,
      lineHeight: 18,
      weight: 600,
    });
    expect(paneChromeTokens("light").fonts.caption).toEqual({
      size: 11,
      lineHeight: 16,
      weight: 400,
    });
  });

  test("resolve opaque colors per scheme, light cards brighter than dark ones", () => {
    const dark = paneChromeTokens("dark").colors;
    const light = paneChromeTokens("light").colors;
    const luma = (color: { r: number; g: number; b: number }) => color.r + color.g + color.b;
    expect(luma(light.cardFocused)).toBeGreaterThan(luma(dark.cardFocused));
    expect(luma(light.title)).toBeLessThan(luma(dark.title));
    for (const color of Object.values(dark)) {
      expect(color.alpha).toBeGreaterThan(0);
      for (const channel of [color.r, color.g, color.b]) {
        expect(Number.isInteger(channel)).toBe(true);
        expect(channel).toBeGreaterThanOrEqual(0);
        expect(channel).toBeLessThanOrEqual(255);
      }
    }
  });

  test("reads the scheme from the root `.dark` class", () => {
    const root = document.createElement("html");
    expect(documentScheme(root)).toBe("light");
    root.classList.add("dark");
    expect(documentScheme(root)).toBe("dark");
  });
});

import { describe, expect, test } from "vitest";

import { paneChromeTokens } from "./pane-chrome-tokens.ts";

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

  test("resolve opaque colors per scheme, matching decision 0138 pane focus tokens and the 0156 light values", () => {
    const dark = paneChromeTokens("dark").colors;
    const light = paneChromeTokens("light").colors;
    const luma = (color: { r: number; g: number; b: number }) => color.r + color.g + color.b;
    expect(dark.cardFocused).toEqual({ r: 0x1d, g: 0x1d, b: 0x23, alpha: 1 });
    expect(dark.card).toEqual({ r: 0x15, g: 0x15, b: 0x1a, alpha: 1 });
    expect(dark.cardSolo).toEqual({ r: 0x15, g: 0x15, b: 0x1a, alpha: 1 });
    expect(dark.ground).toEqual({ r: 0x05, g: 0x05, b: 0x07, alpha: 1 });
    expect(light.cardFocused).toEqual({ r: 0xff, g: 0xff, b: 0xff, alpha: 1 });
    expect(light.card).toEqual({ r: 0xf6, g: 0xf6, b: 0xf7, alpha: 1 });
    expect(light.cardSolo).toEqual({ r: 0xff, g: 0xff, b: 0xff, alpha: 1 });
    expect(light.ground).toEqual({ r: 0xee, g: 0xee, b: 0xf0, alpha: 1 });
    expect(luma(light.cardFocused)).toBeGreaterThan(luma(dark.cardFocused));
    expect(luma(light.title)).toBeLessThan(luma(dark.title));
    for (const color of Object.values(dark)) {
      expect(color).toBeDefined();
      if (!color) continue;
      expect(color.alpha).toBeGreaterThan(0);
      for (const channel of [color.r, color.g, color.b]) {
        expect(Number.isInteger(channel)).toBe(true);
        expect(channel).toBeGreaterThanOrEqual(0);
        expect(channel).toBeLessThanOrEqual(255);
      }
    }
  });
});

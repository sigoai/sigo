import assert from "node:assert/strict";

import { test } from "vitest";

import { generatedPalettes, generatedThemeClassTokens } from "./palette.generated.ts";
import { paletteFor, type ThemePalette } from "./palette.ts";
import { toThemeVars } from "./themeVars.ts";

const PALETTES = [
  generatedPalettes.ios.dark,
  generatedPalettes.ios.light,
  generatedPalettes.android.dark,
  generatedPalettes.android.light,
] as const;

test("四档调色板的键都在 className token 表里，必有键四档齐全", () => {
  const known = new Set(generatedThemeClassTokens.map(({ key }) => key));
  for (const palette of PALETTES) {
    for (const key of Object.keys(palette)) assert.ok(known.has(key as never), key);
  }
  for (const key of ["surfaceCanvas", "fg", "accent", "statusAttention"] as const) {
    for (const palette of PALETTES) assert.ok(palette[key], key);
  }
});

test("按平台取调色板：iOS 纯黑 / 纯白底，Android 走 M3 surface", () => {
  const iosDark: ThemePalette = paletteFor("dark", "ios");
  const iosLight: ThemePalette = paletteFor("light", "ios");
  const androidDark: ThemePalette = paletteFor("dark", "android");
  assert.equal(iosDark.surfaceCanvas, "#000000");
  assert.equal(iosLight.surfaceCanvas, "#FFFFFF");
  assert.equal(iosDark.statusAttention, "#FF453A");
  assert.equal(androidDark.surfaceCanvas, "#121318");
  assert.equal(androidDark.accent, "#BCC2FF");
  assert.equal(androidDark.surfaceGlass, undefined);
});

test("通道串只给四档都是 hex 的 token，rgba 原样透传，缺槽不写变量", () => {
  const iosDark = toThemeVars(generatedPalettes.ios.dark);
  assert.equal(iosDark["--color-surface-canvas"], "0 0 0");
  assert.equal(iosDark["--color-fg"], "255 255 255");
  assert.equal(iosDark["--color-fg-muted"], generatedPalettes.ios.dark.fgMuted);
  assert.equal(iosDark["--color-surface-glass"], generatedPalettes.ios.dark.surfaceGlass);
  const androidDark = toThemeVars(generatedPalettes.android.dark);
  // Android's muted is hex while iOS's is rgba: the same token must use one consistent encoding across variants.
  assert.equal(androidDark["--color-fg-muted"], "#C6C5D0");
  assert.equal(androidDark["--color-surface-glass"], undefined);
});

import { existsSync } from "node:fs";
import { join } from "node:path";

import { expect, test } from "vitest";

import { bundledFontCss, FONT_ALIASES, FONTS_DIR, readBundledFaces } from "./render-fonts.ts";

test("every bundled face has its font file and its license", () => {
  const files = readBundledFaces().flatMap((face) => [face.file, face.license]);
  expect(files.filter((file) => !existsSync(join(FONTS_DIR, file)))).toEqual([]);
});

test("Chinese is the lowest fallback of every family, so it never replaces a glyph of another font", () => {
  const faces = [...bundledFontCss("/").matchAll(/font-family:"([^"]+)";.*?url\(\/([^)]+)\)/g)];
  const wrong = Object.values(FONT_ALIASES)
    .flat()
    .filter((family) => {
      const chinese = faces
        .filter((face) => face[1] === family)
        .map((face) => face[2]?.startsWith("noto-sans-sc-"));
      // The face declared last is tried first
      return !chinese.includes(true) || chinese.lastIndexOf(true) > chinese.indexOf(false);
    });
  expect(wrong).toEqual([]);
});

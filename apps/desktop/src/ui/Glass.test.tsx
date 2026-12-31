import { tokenColor } from "@sigo/design-tokens";
import { expect, test } from "nsh/test";

import { floatingMaterial, glassClass, glassStyle } from "./Glass.ts";

test("glass starts at macOS 26 and nowhere else", () => {
  expect(floatingMaterial("macos", "27.2.1")).toBe("liquid");
  expect(floatingMaterial("macos", "26.0")).toBe("liquid");
  expect(floatingMaterial("macos", "15.7")).toBe("opaque");
  expect(floatingMaterial("macos", "0.0")).toBe("opaque");
  expect(floatingMaterial("windows", "26.0")).toBe("opaque");
});

test("glass has its color in the tint and never a fill or a border over it", () => {
  const fill = "bg-surface-popover border border-line shadow-md";
  expect(glassClass(fill, "liquid")).toBe("glass");
  expect(glassClass(fill, "opaque")).toBe(fill);

  const style = glassStyle("surface-glass-tint", "liquid");
  expect(style.backgroundColor).toBe(undefined);
  expect(typeof style.glassTintColor).toBe("string");
  expect(typeof style.boxShadow).toBe("string");
  expect(Object.keys(glassStyle("surface-glass-tint", "opaque")).length).toBe(0);
});

test("the tint lets what is behind show in both appearances", () => {
  for (const tint of ["surface-glass-tint", "surface-glass-tint-field"]) {
    for (const mode of ["web-dark", "web-light"] as const) {
      const alpha = tokenColor(tint, mode)?.alpha ?? 1;
      expect(alpha > 0.2 && alpha <= 0.8).toBe(true);
    }
  }
});

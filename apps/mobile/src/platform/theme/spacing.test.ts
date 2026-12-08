import { createRequire } from "node:module";

import { MOBILE_LAYOUT } from "@sigo/design-tokens";
import { describe, expect, it } from "vitest";

// Inset's `px-gutter` must be defined in mobile's Tailwind config; otherwise NativeWind drops the class and leaves no horizontal padding.
const require = createRequire(import.meta.url);

describe("mobile Tailwind 布局间距", () => {
  it("gutter 按 design-tokens 解析为 16px，默认 4px 网格仍在", () => {
    const resolveConfig = require("tailwindcss/resolveConfig") as (config: unknown) => {
      theme: { spacing: Record<string, string> };
    };
    const { spacing } = resolveConfig(require("../../../tailwind.config.js")).theme;
    expect(MOBILE_LAYOUT.gutter).toBe(16);
    expect(spacing.gutter).toBe("16px");
    expect(spacing["4"]).toBe("1rem");
  });
});

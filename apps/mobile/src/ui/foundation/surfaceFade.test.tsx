import { describe, expect, it } from "vitest";

import { surfaceFade } from "./surfaceFade.ts";

describe("surfaceFade", () => {
  it("顶部实心：从屏底色淡到同色全透明", () => {
    expect(surfaceFade("#f9f9fb", "top", 72)).toBe(
      "linear-gradient(to bottom, #f9f9fb 72%, #f9f9fb00)",
    );
  });

  it("底部实心：自上而下从全透明到实心，实心段从 at 起", () => {
    expect(surfaceFade("#0c0f16", "bottom", 45)).toBe(
      "linear-gradient(to bottom, #0c0f1600, #0c0f16 45%)",
    );
  });
});

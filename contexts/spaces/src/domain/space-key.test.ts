import { describe, expect, it } from "vitest";

import { defaultSpaceColor, isValidSpaceKey, suggestSpaceKey } from "./space-key.ts";

// Expected values come from design decision 0087 (DeskNewWorkspace board), not from the implementation.
describe("suggestSpaceKey", () => {
  it("uses the initials of a 2-5 word name", () => {
    expect(suggestSpaceKey("Mobile app")).toBe("MA");
    expect(suggestSpaceKey("Platform tools team")).toBe("PTT");
    expect(suggestSpaceKey("a b c d e")).toBe("ABCDE");
  });

  it("uses the first 3 letters of a one-word name", () => {
    expect(suggestSpaceKey("Payments")).toBe("PAY");
    expect(suggestSpaceKey("  growth ")).toBe("GRO");
  });

  it("drops non-letters", () => {
    expect(suggestSpaceKey("Q4 launch")).toBe("QL");
    expect(suggestSpaceKey("2026")).toBe("");
    expect(suggestSpaceKey("Café")).toBe("CAF");
  });

  it("caps names with more than 5 words at 5 initials", () => {
    expect(suggestSpaceKey("one two three four five six")).toBe("OTTFF");
  });

  it("appends the next letter of the name when the key is taken", () => {
    expect(suggestSpaceKey("Mobile app", new Set(["MA"]))).toBe("MAO");
    expect(suggestSpaceKey("Payments", new Set(["PAY"]))).toBe("PAYM");
    expect(suggestSpaceKey("Payments", new Set(["PAY", "PAYM"]))).toBe("PAYE");
  });

  it("keeps the base key when no longer candidate is free", () => {
    expect(suggestSpaceKey("Ab", new Set(["AB"]))).toBe("AB");
  });

  it("returns an empty key for a blank name", () => {
    expect(suggestSpaceKey("   ")).toBe("");
  });
});

describe("isValidSpaceKey", () => {
  it("accepts 2-5 uppercase letters A-Z", () => {
    expect(isValidSpaceKey("PA")).toBe(true);
    expect(isValidSpaceKey("PAYMS")).toBe(true);
  });

  it("rejects other shapes", () => {
    for (const key of ["P", "PAYMEN", "pay", "PA1", "PÄY", "", "PA Y"]) {
      expect(isValidSpaceKey(key)).toBe(false);
    }
  });
});

describe("defaultSpaceColor", () => {
  it("picks the first tone none of your Spaces use", () => {
    expect(defaultSpaceColor([])).toBe("tile-1");
    expect(defaultSpaceColor(["tile-1", "tile-3"])).toBe("tile-2");
  });

  it("falls back to tone 1 when every tone is used", () => {
    expect(defaultSpaceColor(["tile-4", "tile-3", "tile-2", "tile-1"])).toBe("tile-1");
  });
});

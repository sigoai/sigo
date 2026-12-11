import { describe, expect, it } from "vitest";

import {
  defaultWorkspaceColor,
  isValidWorkspaceKey,
  suggestWorkspaceKey,
} from "./workspace-key.ts";

// Expected values come from design decision 0087 (DeskNewWorkspace board), not from the implementation.
describe("suggestWorkspaceKey", () => {
  it("uses the initials of a 2-5 word name", () => {
    expect(suggestWorkspaceKey("Mobile app")).toBe("MA");
    expect(suggestWorkspaceKey("Platform tools team")).toBe("PTT");
    expect(suggestWorkspaceKey("a b c d e")).toBe("ABCDE");
  });

  it("uses the first 3 letters of a one-word name", () => {
    expect(suggestWorkspaceKey("Payments")).toBe("PAY");
    expect(suggestWorkspaceKey("  growth ")).toBe("GRO");
  });

  it("drops non-letters", () => {
    expect(suggestWorkspaceKey("Q4 launch")).toBe("QL");
    expect(suggestWorkspaceKey("2026")).toBe("");
    expect(suggestWorkspaceKey("Café")).toBe("CAF");
  });

  it("caps names with more than 5 words at 5 initials", () => {
    expect(suggestWorkspaceKey("one two three four five six")).toBe("OTTFF");
  });

  it("appends the next letter of the name when the key is taken", () => {
    expect(suggestWorkspaceKey("Mobile app", new Set(["MA"]))).toBe("MAO");
    expect(suggestWorkspaceKey("Payments", new Set(["PAY"]))).toBe("PAYM");
    expect(suggestWorkspaceKey("Payments", new Set(["PAY", "PAYM"]))).toBe("PAYE");
  });

  it("keeps the base key when no longer candidate is free", () => {
    expect(suggestWorkspaceKey("Ab", new Set(["AB"]))).toBe("AB");
  });

  it("returns an empty key for a blank name", () => {
    expect(suggestWorkspaceKey("   ")).toBe("");
  });
});

describe("isValidWorkspaceKey", () => {
  it("accepts 2-5 uppercase letters A-Z", () => {
    expect(isValidWorkspaceKey("PA")).toBe(true);
    expect(isValidWorkspaceKey("PAYMS")).toBe(true);
  });

  it("rejects other shapes", () => {
    for (const key of ["P", "PAYMEN", "pay", "PA1", "PÄY", "", "PA Y"]) {
      expect(isValidWorkspaceKey(key)).toBe(false);
    }
  });
});

describe("defaultWorkspaceColor", () => {
  it("picks the first tone none of your Workspaces use", () => {
    expect(defaultWorkspaceColor([])).toBe("tile-1");
    expect(defaultWorkspaceColor(["tile-1", "tile-3"])).toBe("tile-2");
  });

  it("falls back to tone 1 when every tone is used", () => {
    expect(defaultWorkspaceColor(["tile-4", "tile-3", "tile-2", "tile-1"])).toBe("tile-1");
  });
});
